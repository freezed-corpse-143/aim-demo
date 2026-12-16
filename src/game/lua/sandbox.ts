/**
 * wasmoon（真实 Lua 5.4，wasm）受限沙箱。
 *
 * 安全边界：
 * - 只打开 base/string/table/math/utf8；不打开 io/os/debug/package/coroutine。
 * - 前导代码执行后从全局移除 load/loadfile/dofile/collectgarbage/print/warn/rawset/
 *   pcall/xpcall/setmetatable，以及 string.dump、math.random/randomseed。
 *   移除 pcall/xpcall 使指令/内存超限错误无法被脚本吞掉；移除 setmetatable 使脚本
 *   无法注册 __gc 终结器（否则 lua_close 可被死循环阻塞）。
 * - 不使用 wasmoon 的 JS 互操作（enableProxy/injectObjects=false），上下文只经底层
 *   C API 以 number/string/boolean/table 写入，从不把 JS 对象/函数/Proxy 推入 Lua。
 * - traceAllocations 自定义分配器 + setMemoryMax 限制 Lua 堆；count hook 限制指令数；
 *   宿主 Worker 另有墙钟超时并可终止。
 */

import { LUA_REGISTRYINDEX, LuaEngine, LuaFactory, LuaLibraries, LuaReturn, LuaType } from "wasmoon";
import type { LuaWasm } from "wasmoon";
import { LUA_PRELUDE } from "./prelude";
import {
  errorMessage,
  utf8ByteLength,
  utf8Bytes,
  validateLuaContext,
  validateLuaParams,
  type LuaContextInput,
  type LuaEffectiveLimits,
  type LuaNextOutcome,
  type LuaScriptError,
} from "./protocol";

/** 指令预算检查掩码：LUA_MASKCOUNT。 */
const LUA_MASKCOUNT = 8;
const MAX_ERROR_CHARS = 600;

export class LuaSandboxError extends Error {
  readonly error: LuaScriptError;
  constructor(error: LuaScriptError) {
    super(error.message);
    this.name = "LuaSandboxError";
    this.error = error;
  }
}

interface WasmModuleExtras {
  _malloc(size: number): number;
  _free(pointer: number): void;
  addFunction(fn: (...args: number[]) => void, signature: string): number;
  removeFunction(pointer: number): void;
  HEAPU8: Uint8Array;
}

export interface LuaSandboxOptions {
  /** Node 文件路径或浏览器 URL，指向 wasmoon 的 glue.wasm（本地随包分发，不用 CDN）。 */
  wasmLocation: string;
  source: string;
  scriptId: string;
  seed: number;
  /** 已在宿主校验/合并的脚本参数快照。 */
  params: Record<string, unknown>;
  limits: LuaEffectiveLimits;
}

export interface LuaSandbox {
  /** 同步调用 next_spawn；不做墙钟超时（由 Worker 客户端负责终止死循环）。 */
  next(ctx: LuaContextInput): LuaNextOutcome;
  destroy(): void;
}

interface BudgetState {
  active: boolean;
  limit: number;
  spent: number;
  totalLimit: number;
  totalSpent: number;
  exceeded: boolean;
  interval: number;
}

export async function openLuaSandbox(options: LuaSandboxOptions): Promise<LuaSandbox> {
  const { limits } = options;
  if (typeof options.source !== "string") {
    throw new LuaSandboxError({ code: "runtime", message: "脚本源码必须是字符串" });
  }
  const sourceBytes = utf8Bytes(options.source);
  if (sourceBytes.length > limits.maxSourceBytes) {
    throw new LuaSandboxError({
      code: "source-too-large",
      message: `脚本源码超过 ${limits.maxSourceBytes} 字节上限`,
    });
  }
  const params = options.params ?? {};
  const paramsError = validateLuaParams(params, limits);
  if (paramsError) throw new LuaSandboxError(paramsError);

  let engine: LuaEngine | null = null;
  let lua: LuaWasm | null = null;
  let mod: WasmModuleExtras | null = null;
  let hookPtr = 0;
  let broken = false;
  let destroyed = false;
  let invokeRef = 0;
  let nextRef = 0;
  let L = 0;

  const budget: BudgetState = {
    active: false,
    limit: 0,
    spent: 0,
    totalLimit: limits.instructionBudgetTotal,
    totalSpent: 0,
    exceeded: false,
    interval: limits.hookInterval,
  };

  const cleanupPartial = (): void => {
    budget.active = false;
    if (lua && L) {
      try { lua.lua_sethook(L, 0, 0, 0); } catch { /* ignore */ }
    }
    if (engine) {
      try { engine.global.close(); } catch { /* ignore */ }
    }
    if (mod && hookPtr) {
      try { mod.removeFunction(hookPtr); } catch { /* ignore */ }
      hookPtr = 0;
    }
  };

  try {
    let wasm: LuaWasm;
    try {
      const factory = new LuaFactory(options.wasmLocation);
      wasm = await factory.getLuaModule();
    } catch (error) {
      throw new LuaSandboxError({ code: "worker-error", message: `Lua 运行时加载失败：${errorMessage(error, "wasm")}` });
    }
    try {
      engine = new LuaEngine(wasm, {
        openStandardLibs: false,
        traceAllocations: true,
        enableProxy: false,
        injectObjects: false,
      });
    } catch (error) {
      throw new LuaSandboxError({ code: "memory", message: `Lua 状态创建失败：${errorMessage(error, "init")}` });
    }
    lua = engine.global.lua;
    L = engine.global.address;
    mod = lua.module as unknown as WasmModuleExtras;
    engine.global.setMemoryMax(limits.memoryBytes);

    try {
      engine.global.loadLibrary(LuaLibraries.Base);
      engine.global.loadLibrary(LuaLibraries.String);
      engine.global.loadLibrary(LuaLibraries.Table);
      engine.global.loadLibrary(LuaLibraries.Math);
      lua.luaopen_utf8(L);
      lua.lua_setglobal(L, "utf8");
    } catch (error) {
      throw new LuaSandboxError({ code: "memory", message: `Lua 基础库初始化失败：${errorMessage(error, "libs")}` });
    }
    lua.lua_settop(L, 0);

    // 指令预算 hook：超限时向 Lua 抛错；pcall/xpcall 已被移除，脚本无法捕获。
    try {
      hookPtr = mod.addFunction((Lhook: number) => {
        if (!budget.active) return;
        budget.spent += budget.interval;
        budget.totalSpent += budget.interval;
        if (budget.spent >= budget.limit) {
          budget.exceeded = true;
          const message = "instruction budget exceeded";
          try {
            lua!.lua_pushlstring(Lhook, message, message.length);
          } catch {
            /* 分配失败时直接在栈顶抛错 */
          }
          lua!.lua_error(Lhook);
        }
      }, "vii");
    } catch (error) {
      throw new LuaSandboxError({ code: "worker-error", message: `无法安装指令预算 hook：${errorMessage(error, "hook")}` });
    }
    lua.lua_sethook(L, hookPtr, LUA_MASKCOUNT, limits.hookInterval);

    /** 计算本次调用的可用指令预算（按 hookInterval 向下取整）；不激活 hook。 */
    const prepareBudget = (perCall: number): boolean => {
      const remaining = budget.totalLimit - budget.totalSpent;
      const raw = Math.min(perCall, remaining);
      const rounded = Math.floor(raw / budget.interval) * budget.interval;
      if (rounded < budget.interval) return false;
      budget.limit = rounded;
      budget.spent = 0;
      budget.exceeded = false;
      budget.active = false;
      return true;
    };

    const pop = (count: number): void => {
      const top = lua!.lua_gettop(L);
      lua!.lua_settop(L, Math.max(0, top - count));
    };

    const pushString = (text: string): void => {
      lua!.lua_pushlstring(L, text, utf8ByteLength(text));
    };

    const readError = (): string => {
      const type = lua!.lua_type(L, -1);
      if (type === LuaType.String) {
        if (lua!.lua_rawlen(L, -1) > MAX_ERROR_CHARS) return "script error (message too long)";
        const msg = lua!.lua_tolstring(L, -1, null);
        return typeof msg === "string" && msg.length > 0 ? msg.slice(0, MAX_ERROR_CHARS) : "script error";
      }
      if (type === LuaType.Number) {
        const msg = lua!.lua_tolstring(L, -1, null);
        return typeof msg === "string" && msg.length > 0 ? msg.slice(0, MAX_ERROR_CHARS) : "script error";
      }
      if (type === LuaType.Nil || type === LuaType.None) return "script error";
      return `script error (${lua!.lua_typename(L, type)})`;
    };

    const mapExecutionError = (status: number, message: string): LuaScriptError => {
      if (budget.exceeded || message === "instruction budget exceeded") {
        return { code: "budget", message: "instruction budget exceeded" };
      }
      if (status === LuaReturn.ErrorMem || message.includes("not enough memory")) {
        return { code: "memory", message: "not enough memory" };
      }
      return { code: "runtime", message };
    };

    /** 栈顶是已加载函数与参数；执行 pcall 并按预算/错误码返回。 */
    const callProtected = (nargs: number, nresults: number, perCall: number): LuaScriptError | null => {
      if (!prepareBudget(perCall)) {
        lua!.lua_settop(L, 0);
        return { code: "budget", message: "instruction budget exceeded" };
      }
      budget.active = true;
      let status: number;
      try {
        status = lua!.lua_pcallk(L, nargs, nresults, 0, 0, 0);
      } catch (error) {
        budget.active = false;
        broken = true;
        lua!.lua_settop(L, 0);
        return { code: "worker-error", message: `Lua 执行异常中断：${errorMessage(error, "wasm")}` };
      }
      budget.active = false;
      if (budget.exceeded) {
        lua!.lua_settop(L, 0);
        return { code: "budget", message: "instruction budget exceeded" };
      }
      if (status !== LuaReturn.Ok) {
        const message = readError();
        lua!.lua_settop(L, 0);
        return mapExecutionError(status, message);
      }
      return null;
    };

    const loadChunk = (source: string, chunkName: string): LuaScriptError | null => {
      const bytes = utf8Bytes(source);
      const ptr = mod!._malloc(Math.max(1, bytes.length));
      if (!ptr) return { code: "memory", message: "not enough memory" };
      try {
        if (bytes.length) mod!.HEAPU8.set(bytes, ptr);
        const status = lua!.luaL_loadbufferx(L, ptr, bytes.length, chunkName, null);
        if (status !== LuaReturn.Ok) {
          const message = readError();
          lua!.lua_settop(L, 0);
          if (status === LuaReturn.ErrorSyntax) return { code: "syntax", message };
          if (status === LuaReturn.ErrorMem) return { code: "memory", message: "not enough memory" };
          return { code: "runtime", message };
        }
        return null;
      } finally {
        mod!._free(ptr);
      }
    };

    // 1) 前导代码：捕获内建函数、生成 RNG 与只读代理，返回 invoke(fn, raw)。
    lua.lua_settop(L, 0);
    const preludeLoad = loadChunk(LUA_PRELUDE, "@lua-prelude");
    if (preludeLoad) throw new LuaSandboxError(preludeLoad);
    const seed = Number.isFinite(options.seed) ? Math.trunc(options.seed) >>> 0 : 0;
    lua.lua_pushinteger(L, BigInt(seed));
    const preludeErr = callProtected(1, 1, limits.instructionBudgetPerCall);
    if (preludeErr) throw new LuaSandboxError(preludeErr);
    if (lua.lua_type(L, -1) !== LuaType.Function) {
      throw new LuaSandboxError({ code: "worker-error", message: "Lua 前导代码未返回调用函数" });
    }
    invokeRef = lua.luaL_ref(L, LUA_REGISTRYINDEX);

    // 2) 清理全局能力；此后用户脚本看不到这些内建函数。
    const removeGlobals = [
      "load",
      "loadfile",
      "dofile",
      "collectgarbage",
      "print",
      "warn",
      "rawset",
      "pcall",
      "xpcall",
      "setmetatable",
    ];
    for (const name of removeGlobals) {
      lua.lua_pushnil(L);
      lua.lua_setglobal(L, name);
    }
    const rawNilField = (globalName: string, field: string): void => {
      lua!.lua_getglobal(L, globalName);
      pushString(field);
      lua!.lua_pushnil(L);
      lua!.lua_rawset(L, -3);
      lua!.lua_settop(L, 0);
    };
    rawNilField("string", "dump");
    rawNilField("math", "random");
    rawNilField("math", "randomseed");

    // 3) 用户脚本文本：加载（语法错误在源码编译期）并执行顶层定义。
    lua.lua_settop(L, 0);
    const chunkName = `@${(options.scriptId || "script").slice(0, 64)}`;
    const userLoad = loadChunk(options.source, chunkName);
    if (userLoad) throw new LuaSandboxError(userLoad);
    const userErr = callProtected(0, 0, limits.instructionBudgetPerCall);
    if (userErr) throw new LuaSandboxError(userErr);
    lua.lua_settop(L, 0);

    const nextType = lua.lua_getglobal(L, "next_spawn");
    if (nextType !== LuaType.Function) {
      lua.lua_settop(L, 0);
      throw new LuaSandboxError({ code: "runtime", message: "next_spawn 必须是全局函数" });
    }
    nextRef = lua.luaL_ref(L, LUA_REGISTRYINDEX);
    lua.lua_settop(L, 0);

    // ---- 上下文写入（只用底层 C API；参数/数值都是纯 Lua 值） ----
    const pushValue = (value: unknown, depth: number): void => {
      if (depth > 16) throw new Error("上下文嵌套过深");
      if (value === null || value === undefined) {
        lua!.lua_pushnil(L);
      } else if (typeof value === "boolean") {
        lua!.lua_pushboolean(L, value ? 1 : 0);
      } else if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("上下文包含非有限数值");
        lua!.lua_pushnumber(L, value);
      } else if (typeof value === "string") {
        pushString(value);
      } else if (Array.isArray(value)) {
        lua!.lua_createtable(L, value.length, 0);
        const tableIndex = lua!.lua_gettop(L);
        for (let i = 0; i < value.length; i++) {
          lua!.lua_pushnumber(L, i + 1);
          pushValue(value[i], depth + 1);
          lua!.lua_rawset(L, tableIndex);
        }
      } else if (typeof value === "object") {
        const record = value as Record<string, unknown>;
        const keys = Object.keys(record);
        lua!.lua_createtable(L, 0, keys.length);
        const tableIndex = lua!.lua_gettop(L);
        for (const key of keys) {
          const entry = record[key];
          if (entry === undefined) continue;
          pushString(key);
          pushValue(entry, depth + 1);
          lua!.lua_rawset(L, tableIndex);
        }
      } else {
        throw new Error("上下文包含不支持的 JS 值");
      }
    };

    const pushRawContext = (ctx: LuaContextInput): void => {
      const raw: Record<string, unknown> = {
        time_ms: ctx.timeMs,
        remaining_ms: ctx.remainingMs,
        next_beat_ms: ctx.nextBeatMs,
        width: ctx.width,
        height: ctx.height,
        crosshair: { x: ctx.crosshair.x, y: ctx.crosshair.y },
        targets: ctx.targets.map((target) => ({
          id: target.id,
          x: target.x,
          y: target.y,
          radius_px: target.radiusPx,
          born_ms: target.bornAtMs,
        })),
        last_spawn: ctx.lastSpawn
          ? { x: ctx.lastSpawn.x, y: ctx.lastSpawn.y, at_ms: ctx.lastSpawn.atMs }
          : null,
        last_hit: ctx.lastHit
          ? { x: ctx.lastHit.x, y: ctx.lastHit.y, rt_ms: ctx.lastHit.rtMs }
          : null,
        stats: { clicks: ctx.stats.clicks, hits: ctx.stats.hits, misses: ctx.stats.misses },
        params,
      };
      pushValue(raw, 0);
    };

    const parseReturn = (): LuaNextOutcome => {
      const top = lua!.lua_gettop(L);
      if (top < 1) return { kind: "wait" };
      const valueType = lua!.lua_type(L, -1);
      if (valueType === LuaType.Nil) return { kind: "wait" };
      if (valueType !== LuaType.Table) {
        return { kind: "error", error: { code: "invalid-output", message: "next_spawn 必须返回 nil 或 {at_ms, x, y}" } };
      }
      const tableIndex = lua!.lua_absindex(L, -1);
      const seen = new Set<string>();
      let bad = false;
      let badMessage = "";
      lua!.lua_pushnil(L);
      for (;;) {
        const hasNext = lua!.lua_next(L, tableIndex);
        if (!hasNext) break;
        const keyType = lua!.lua_type(L, -2);
        if (keyType !== LuaType.String) {
          bad = true;
          badMessage = "next_spawn 返回表包含非字符串键";
          break;
        }
        if (lua!.lua_rawlen(L, -2) > 16) {
          bad = true;
          badMessage = "next_spawn 返回表包含非法键";
          break;
        }
        const key = lua!.lua_tolstring(L, -2, null);
        if (typeof key !== "string" || (key !== "at_ms" && key !== "x" && key !== "y") || seen.has(key)) {
          bad = true;
          badMessage = "next_spawn 返回表只允许 at_ms、x、y";
          break;
        }
        seen.add(key);
        if (seen.size > 3) {
          bad = true;
          badMessage = "next_spawn 返回表字段过多";
          break;
        }
        pop(1); // 弹出 value，保留 key 供 lua_next 继续
      }
      if (bad) {
        lua!.lua_settop(L, 0);
        return { kind: "error", error: { code: "invalid-output", message: badMessage } };
      }
      const readField = (key: string): { ok: boolean; value: number } => {
        pushString(key);
        lua!.lua_rawget(L, tableIndex);
        const type = lua!.lua_type(L, -1);
        if (type !== LuaType.Number) {
          pop(1);
          return { ok: false, value: 0 };
        }
        const num = lua!.lua_tonumberx(L, -1, 0);
        pop(1);
        return { ok: Number.isFinite(num), value: num };
      };
      const at = readField("at_ms");
      const x = readField("x");
      const y = readField("y");
      if (!at.ok || !x.ok || !y.ok) {
        return { kind: "error", error: { code: "invalid-output", message: "next_spawn 必须返回数值 at_ms、x、y" } };
      }
      if (at.value < 0 || at.value > limits.maxAtMs) {
        return { kind: "error", error: { code: "invalid-output", message: `at_ms 超出 [0, ${limits.maxAtMs}] 毫秒` } };
      }
      if (x.value < 0 || x.value > 1 || y.value < 0 || y.value > 1) {
        return { kind: "error", error: { code: "invalid-output", message: "x/y 必须归一化到 [0,1]" } };
      }
      return { kind: "spawn", intent: { atMs: at.value, x: x.value, y: y.value } };
    };

    const sandbox: LuaSandbox = {
      next(ctx: LuaContextInput): LuaNextOutcome {
        if (destroyed) return { kind: "error", error: { code: "disposed", message: "Lua 沙箱已释放" } };
        if (broken) return { kind: "error", error: { code: "worker-error", message: "Lua 沙箱已不可用" } };
        const contextError = validateLuaContext(ctx, limits);
        if (contextError) return { kind: "error", error: contextError };
        lua!.lua_settop(L, 0);
        // invoke(next_spawn, rawCtx)
        lua!.lua_rawgeti(L, LUA_REGISTRYINDEX, BigInt(invokeRef));
        lua!.lua_rawgeti(L, LUA_REGISTRYINDEX, BigInt(nextRef));
        if (!prepareBudget(limits.instructionBudgetPerCall)) {
          lua!.lua_settop(L, 0);
          return { kind: "error", error: { code: "budget", message: "instruction budget exceeded" } };
        }
        // 写入上下文由宿主完成，不激活 hook；随后才进入 Lua 执行。
        try {
          pushRawContext(ctx);
        } catch (error) {
          lua!.lua_settop(L, 0);
          return { kind: "error", error: { code: "invalid-context", message: errorMessage(error, "上下文无法写入 Lua") } };
        }
        budget.active = true;
        let status: number;
        try {
          status = lua!.lua_pcallk(L, 2, 1, 0, 0, 0);
        } catch (error) {
          budget.active = false;
          broken = true;
          lua!.lua_settop(L, 0);
          return { kind: "error", error: { code: "worker-error", message: `Lua 执行异常中断：${errorMessage(error, "wasm")}` } };
        }
        budget.active = false;
        if (budget.exceeded) {
          lua!.lua_settop(L, 0);
          return { kind: "error", error: { code: "budget", message: "instruction budget exceeded" } };
        }
        if (status !== LuaReturn.Ok) {
          const message = readError();
          lua!.lua_settop(L, 0);
          return { kind: "error", error: mapExecutionError(status, message) };
        }
        const outcome = parseReturn();
        lua!.lua_settop(L, 0);
        return outcome;
      },
      destroy(): void {
        if (destroyed) return;
        destroyed = true;
        budget.active = false;
        if (!lua || !L) return;
        try { lua.lua_sethook(L, 0, 0, 0); } catch { /* ignore */ }
        if (!broken && engine) {
          try { engine.global.close(); } catch { /* ignore */ }
        }
        if (mod && hookPtr) {
          try { mod.removeFunction(hookPtr); } catch { /* ignore */ }
          hookPtr = 0;
        }
      },
    };
    return sandbox;
  } catch (error) {
    cleanupPartial();
    if (error instanceof LuaSandboxError) throw error;
    throw new LuaSandboxError({ code: "worker-error", message: errorMessage(error, "Lua 初始化失败") });
  }
}
