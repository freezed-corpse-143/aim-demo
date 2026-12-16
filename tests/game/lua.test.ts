import { describe, expect, it, vi } from "vitest";
import { mulberry32 } from "../../src/model/prng";
import {
  LuaSandboxError,
  openLuaSandbox,
  type LuaSandbox,
  type LuaSandboxOptions,
} from "../../src/game/lua/sandbox";
import { hashLuaScript, startLuaScriptRunner } from "../../src/game/lua/client";
import {
  mergeLuaParams,
  resolveLuaLimits,
  validateLuaParams,
  type LuaContextInput,
  type LuaErrorCode,
  type LuaNextOutcome,
  type LuaRunnerStartResult,
  type LuaWorkerLike,
  type LuaWorkerRequest,
  type LuaScriptRunnerOptions,
} from "../../src/game/lua/protocol";
import { POSITION_PARAM_DEFAULTS } from "../../src/game/lua/position";

const WASM_PATH = decodeURIComponent(
  new URL("../../node_modules/wasmoon/dist/glue.wasm", import.meta.url).pathname,
).replace(/^\/([A-Za-z]:)/, "$1");

function baseCtx(overrides: Partial<LuaContextInput> = {}): LuaContextInput {
  return {
    timeMs: 1000,
    remainingMs: 60000,
    nextBeatMs: null,
    width: 800,
    height: 600,
    crosshair: { x: 0.4, y: 0.6 },
    targets: [{ id: "t7", x: 0.25, y: 0.75, radiusPx: 24, bornAtMs: 500 }],
    lastSpawn: { x: 0.1, y: 0.2, atMs: 400 },
    lastHit: { x: 0.3, y: 0.4, rtMs: 250 },
    stats: { clicks: 3, hits: 2, misses: 1 },
    ...overrides,
  };
}

async function open(
  source: string,
  options: Partial<LuaSandboxOptions> = {},
): Promise<LuaSandbox> {
  return openLuaSandbox({
    wasmLocation: WASM_PATH,
    source,
    scriptId: "test.lua",
    seed: 1,
    params: {},
    limits: resolveLuaLimits(),
    ...options,
  });
}

async function withSandbox<T>(
  source: string,
  fn: (sandbox: LuaSandbox) => Promise<T> | T,
  options: Partial<LuaSandboxOptions> = {},
): Promise<T> {
  const sandbox = await open(source, options);
  try {
    return await fn(sandbox);
  } finally {
    sandbox.destroy();
  }
}

async function initError(
  source: string,
  options: Partial<LuaSandboxOptions> = {},
): Promise<{ code: LuaErrorCode; message: string }> {
  try {
    const sandbox = await open(source, options);
    sandbox.destroy();
    throw new Error("expected init error");
  } catch (error) {
    if (error instanceof LuaSandboxError) return error.error;
    throw error;
  }
}

describe("lua sandbox · 正常执行与确定性", () => {
  it("执行 next_spawn、跨调用保留脚本状态、nil 表示等待", async () => {
    const source = `
      local left = true
      function next_spawn(ctx)
        if ctx.stats.hits == 0 then return nil end
        local x = left and 0.25 or 0.75
        left = not left
        return { at_ms = ctx.time_ms + 40, x = x, y = 0.5 }
      end
    `;
    await withSandbox(source, (sandbox) => {
      expect(sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 0 } }))).toEqual({ kind: "wait" });
      const first = sandbox.next(baseCtx());
      const second = sandbox.next(baseCtx({ timeMs: 2000 }));
      expect(first).toEqual({ kind: "spawn", intent: { atMs: 1040, x: 0.25, y: 0.5 } });
      expect(second).toEqual({ kind: "spawn", intent: { atMs: 2040, x: 0.75, y: 0.5 } });
    });
  });

  it("ctx 字段完整映射，snake_case 与数组/pairs 可读", async () => {
    const source = `
      function next_spawn(ctx)
        assert(ctx.time_ms == 1234.5)
        assert(ctx.remaining_ms == 60000)
        assert(ctx.next_beat_ms == nil)
        assert(ctx.width == 800 and ctx.height == 600)
        assert(ctx.crosshair.x == 0.4 and ctx.crosshair.y == 0.6)
        assert(#ctx.targets == 1)
        local t = ctx.targets[1]
        assert(t.id == "t7" and t.x == 0.25 and t.y == 0.75 and t.radius_px == 24 and t.born_ms == 500)
        assert(ctx.last_spawn.x == 0.1 and ctx.last_spawn.y == 0.2 and ctx.last_spawn.at_ms == 400)
        assert(ctx.last_hit.x == 0.3 and ctx.last_hit.y == 0.4 and ctx.last_hit.rt_ms == 250)
        assert(ctx.stats.clicks == 3 and ctx.stats.hits == 2 and ctx.stats.misses == 1)
        assert(type(ctx.params) == "table")
        assert(ctx.params.region.cx == 0.5 and ctx.params.extra == "ok")
        assert(ctx.params.region.cx == 0.5)
        assert(ctx.params.list[2] == "b")
        local count = 0
        for k in pairs(ctx.params) do count = count + 1 end
        assert(count >= 3)
        local ids = {}
        for i, v in ipairs(ctx.targets) do ids[#ids + 1] = v.id end
        assert(#ids == 1 and ids[1] == "t7")
        return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
      end
    `;
    await withSandbox(
      source,
      (sandbox) => {
        expect(sandbox.next(baseCtx({ timeMs: 1234.5 }))).toEqual({
          kind: "spawn",
          intent: { atMs: 1274.5, x: 0.5, y: 0.5 },
        });
      },
      { params: { region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, extra: "ok", list: ["a", "b"] } },
    );
  });

  it("无限时长与下一拍用 nil 表示", async () => {
    const source = `
      function next_spawn(ctx)
        assert(ctx.remaining_ms == nil)
        assert(ctx.next_beat_ms == 1500)
        return { at_ms = ctx.next_beat_ms, x = 0.5, y = 0.5 }
      end
    `;
    await withSandbox(source, (sandbox) => {
      expect(sandbox.next(baseCtx({ remainingMs: null, nextBeatMs: 1500 }))).toEqual({
        kind: "spawn",
        intent: { atMs: 1500, x: 0.5, y: 0.5 },
      });
    });
  });

  it("ctx.random 与 mulberry32(seed) 逐位一致、跨调用连续、同种子可复现", async () => {
    const source = `
      function next_spawn(ctx)
        return { at_ms = ctx.time_ms + 40, x = ctx.random(), y = ctx.random() }
      end
    `;
    const expected = mulberry32(987654321);
    const values = Array.from({ length: 4 }, () => expected());
    const run = async (seed: number) => {
      const sandbox = await open(source, { seed });
      try {
        const first = sandbox.next(baseCtx()) as Extract<LuaNextOutcome, { kind: "spawn" }>;
        const second = sandbox.next(baseCtx({ timeMs: 2000 })) as Extract<LuaNextOutcome, { kind: "spawn" }>;
        expect(first.kind).toBe("spawn");
        expect(second.kind).toBe("spawn");
        return [first.intent.x, first.intent.y, second.intent.x, second.intent.y];
      } finally {
        sandbox.destroy();
      }
    };
    const a = await run(987654321);
    const b = await run(987654321);
    const c = await run(123456789);
    expect(a).toEqual(b);
    expect(a).toEqual(values);
    expect(c).not.toEqual(a);
  });

  it("返回边界值（0/1 坐标、900000 ms）合法", async () => {
    const source = `
      function next_spawn(ctx)
        return { at_ms = 900000, x = 1, y = 0 }
      end
    `;
    await withSandbox(source, (sandbox) => {
      expect(sandbox.next(baseCtx())).toEqual({ kind: "spawn", intent: { atMs: 900000, x: 1, y: 0 } });
    });
  });
});

describe("lua sandbox · 隔离与只读上下文", () => {
  it("危险全局、动态加载、文件/系统/调试库与逃逸内建均不存在；无宿主对象", async () => {
    const source = `
      function next_spawn(ctx)
        local banned = { "io", "os", "debug", "package", "require", "load", "loadfile", "dofile",
          "collectgarbage", "print", "warn", "rawset", "pcall", "xpcall", "setmetatable", "coroutine" }
        for _, name in ipairs(banned) do
          assert(_G[name] == nil, name .. " should be nil")
        end
        assert(string.dump == nil)
        assert(math.random == nil and math.randomseed == nil)
        assert(_VERSION == "Lua 5.4")
        local allowed = {
          _G = true, _VERSION = true, assert = true, error = true, getmetatable = true,
          ipairs = true, math = true, next = true, pairs = true, rawget = true, rawlen = true,
          rawequal = true, select = true, string = true, table = true, tonumber = true,
          tostring = true, type = true, utf8 = true, next_spawn = true,
        }
        for k, v in pairs(_G) do
          assert(allowed[k], "unexpected global " .. tostring(k))
          local t = type(v)
          assert(t ~= "userdata" and t ~= "thread", k .. " is " .. t)
        end
        for k in pairs(allowed) do assert(_G[k] ~= nil, "missing global " .. k) end

        assert(type(ctx) == "table" and type(ctx.params) == "table" and type(ctx.targets) == "table")
        assert(type(ctx.random) == "function")
        assert(getmetatable(ctx) == "read-only context")
        assert(getmetatable(ctx.params) == "read-only context")
        assert(getmetatable(ctx.targets) == "read-only context")

        local mt = getmetatable("")
        assert(type(mt) == "table" and type(mt.__index) == "table")
        local function scan(value, path, depth)
          local vt = type(value)
          assert(vt ~= "userdata" and vt ~= "thread", path .. " is " .. vt)
          if vt == "table" and depth < 2 then
            for k, v in pairs(value) do
              assert(type(k) ~= "userdata" and type(k) ~= "thread", path .. " key")
              scan(v, path .. "." .. tostring(k), depth + 1)
            end
          end
        end
        for _, name in ipairs({ "string", "table", "math", "utf8", "_G" }) do
          scan(_G[name], name, 0)
        end
        local ctxKeys = {}
        local allowedCtx = {
          time_ms = true, remaining_ms = true, next_beat_ms = true, width = true, height = true,
          crosshair = true, targets = true, last_spawn = true, last_hit = true, stats = true,
          params = true, random = true,
        }
        for k in pairs(ctx) do
          assert(type(k) == "string" and allowedCtx[k], "unexpected ctx key " .. tostring(k))
          ctxKeys[k] = true
        end
        assert(next(ctxKeys) ~= nil)
        assert(string.upper("ab") == "AB")
        assert(string.gsub("abc", "b", function(s) return string.upper(s) end) == "aBc")
        local seen = {}
        string.gsub("xyz", ".", function(ch) seen[#seen + 1] = ch end)
        assert(table.concat(seen) == "xyz")
        assert(table.concat({ "a", "b" }, "-") == "a-b")
        assert(string.pack ~= nil and string.unpack ~= nil)
        local own = {}
        table.insert(own, "x")
        assert(own[1] == "x" and #own == 1)
        return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
      end
    `;
    await withSandbox(source, (sandbox) => {
      expect(sandbox.next(baseCtx())).toEqual({ kind: "spawn", intent: { atMs: 1040, x: 0.5, y: 0.5 } });
    });
  });

  it("直接改写上下文或嵌套字段报只读错误，原始宿主状态不受影响", async () => {
    const attempts: Array<{ name: string; body: string }> = [
      { name: "顶层", body: "ctx.time_ms = 0" },
      { name: "params", body: "ctx.params.region.cx = 0.1" },
      { name: "targets 项", body: "ctx.targets[1].x = 0.1" },
      { name: "数组追加", body: "ctx.targets[#ctx.targets + 1] = {}" },
      { name: "table.insert", body: "table.insert(ctx.targets, {})" },
      { name: "table.remove", body: "table.remove(ctx.targets, 1)" },
    ];
    for (const attempt of attempts) {
      const source = `
        function next_spawn(ctx)
          ${attempt.body}
          return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
        end
      `;
      await withSandbox(
        source,
        (sandbox) => {
          const result = sandbox.next(baseCtx({ targets: [
            { id: "a", x: 0.25, y: 0.25, radiusPx: 20, bornAtMs: 100 },
            { id: "b", x: 0.75, y: 0.75, radiusPx: 20, bornAtMs: 200 },
          ] }));
          expect(result.kind, attempt.name).toBe("error");
          if (result.kind === "error") {
            expect(result.error.code, attempt.name).toBe("runtime");
            expect(result.error.message, attempt.name).toContain("read-only");
          }
        },
        { params: { region: { cx: 0.5, cy: 0.5, w: 1, h: 1 } } },
      );
    }
  });

  it("脚本保留旧 ctx 无法改写快照；新调用收到全新只读快照", async () => {
    const source = `
      local saved = nil
      function next_spawn(ctx)
        if saved == nil then
          assert(ctx.time_ms == 1000)
        else
          assert(ctx.time_ms == 2000)
          assert(saved.time_ms == 1000)
          assert(saved.params.region.cx == 0.5)
          assert(saved.targets[1].id == "t7")
        end
        saved = ctx
        return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
      end
    `;
    await withSandbox(
      source,
      (sandbox) => {
        expect(sandbox.next(baseCtx({ timeMs: 1000 })).kind).toBe("spawn");
        expect(sandbox.next(baseCtx({ timeMs: 2000 })).kind).toBe("spawn");
      },
      { params: { region: { cx: 0.5, cy: 0.5, w: 1, h: 1 } } },
    );
  });

  it("脚本无法注册 __gc 终结器阻塞销毁（setmetatable 已移除）", async () => {
    const source = `
      function next_spawn(ctx)
        if setmetatable ~= nil then
          setmetatable({}, { __gc = function() while true do end end })
        end
        return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
      end
    `;
    const sandbox = await open(source);
    const result = sandbox.next(baseCtx());
    expect(result.kind).toBe("spawn");
    sandbox.destroy();
  });
});

describe("lua sandbox · 错误、预算与内存上限", () => {
  it("语法错误、顶层运行错误、缺少 next_spawn 与超长源码在初始化阶段拒绝", async () => {
    expect((await initError("function next_spawn(ctx) return { at_ms = 1, x = 0.5, y = 0.5 }")).code).toBe("syntax");
    const runtime = await initError('error("boom")');
    expect(runtime.code).toBe("runtime");
    expect(runtime.message).toContain("boom");
    expect((await initError("local x = 1")).code).toBe("runtime");
    expect((await initError("next_spawn = 1")).code).toBe("runtime");
    const tooLong = await initError(`-- ${"x".repeat(70_000)}`);
    expect(tooLong.code).toBe("source-too-large");
    const mem = await initError('local s = string.rep("a", 100000000)');
    expect(mem.code).toBe("memory");
  });

  it("运行期错误返回 runtime 且错误对象安全转成文本（不触发用户元方法）", async () => {
    const source = `
      function next_spawn(ctx)
        error({ __tostring = function() return "leak" end })
      end
    `;
    await withSandbox(source, (sandbox) => {
      const result = sandbox.next(baseCtx());
      expect(result).toEqual({ kind: "error", error: { code: "runtime", message: "script error (table)" } });
    });
    await withSandbox('function next_spawn(ctx) error(string.rep("x", 100000)) end', (sandbox) => {
      const result = sandbox.next(baseCtx());
      expect(result.kind).toBe("error");
      if (result.kind === "error") {
        expect(result.error.code).toBe("runtime");
        expect(result.error.message).toBe("script error (message too long)");
      }
    });
  });

  it("字符串/表无界增长被 Lua 分配器上限拦住，且之后仍可继续调用", async () => {
    const source = `
      function next_spawn(ctx)
        local mode = ctx.stats.misses
        if mode == 0 then
          local s = string.rep("a", 64 * 1024 * 1024)
          return { at_ms = 40, x = #s > 0 and 0.5 or 0, y = 0.5 }
        end
        if mode == 1 then
          local t = {}
          for i = 1, 100000 do t[i] = string.rep("x", 200) end
          return { at_ms = 40, x = 0.5, y = 0.5 }
        end
        if mode == 2 then
          local s = ""
          while true do s = s .. "0123456789" end
        end
        if mode == 3 then
          local t = {}
          while true do t = { t, t } end
        end
        return { at_ms = 40, x = 0.5, y = 0.5 }
      end
    `;
    const limits = resolveLuaLimits({ memoryBytes: 512 * 1024, instructionBudgetPerCall: 100_000 });
    await withSandbox(
      source,
      (sandbox) => {
        const rep = sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 0 } }));
        expect(rep.kind).toBe("error");
        if (rep.kind === "error") expect(rep.error.code).toBe("memory");
        const table = sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 1 } }));
        expect(table.kind).toBe("error");
        if (table.kind === "error") expect(table.error.code).toBe("memory");
        const concat = sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 2 } }));
        expect(concat.kind).toBe("error");
        if (concat.kind === "error") expect(["memory", "budget"]).toContain(concat.error.code);
        const nest = sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 3 } }));
        expect(nest.kind).toBe("error");
        if (nest.kind === "error") expect(["memory", "budget"]).toContain(nest.error.code);
        expect(sandbox.next(baseCtx({ stats: { clicks: 0, hits: 0, misses: 4 } }))).toEqual({
          kind: "spawn",
          intent: { atMs: 40, x: 0.5, y: 0.5 },
        });
      },
      { limits },
    );
  });

  it("死循环与 pcall 绕过均被指令预算终止并返回 budget", async () => {
    const limits = resolveLuaLimits({ instructionBudgetPerCall: 10_000, instructionBudgetTotal: 100_000 });
    const started = Date.now();
    await withSandbox(
      `
        function next_spawn(ctx)
          local i = 0
          while true do i = i + 1 end
        end
      `,
      (sandbox) => {
        const result = sandbox.next(baseCtx());
        expect(result).toEqual({ kind: "error", error: { code: "budget", message: "instruction budget exceeded" } });
        const again = sandbox.next(baseCtx());
        expect(again.kind).toBe("error");
        if (again.kind === "error") expect(again.error.code).toBe("budget");
      },
      { limits },
    );
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("整局累计指令预算耗尽后拒绝继续调用", async () => {
    const limits = resolveLuaLimits({ instructionBudgetPerCall: 2_000, instructionBudgetTotal: 2_000 });
    const source = `
      function next_spawn(ctx)
        local s = 0
        for i = 1, 700 do s = s + i end
        if s < 0 then return nil end
        return { at_ms = ctx.time_ms + 40, x = 0.5, y = 0.5 }
      end
    `;
    await withSandbox(
      source,
      (sandbox) => {
        const first = sandbox.next(baseCtx());
        expect(first.kind).toBe("spawn");
        const second = sandbox.next(baseCtx({ timeMs: 2000 }));
        expect(second.kind).toBe("error");
        if (second.kind === "error") expect(second.error.code).toBe("budget");
      },
      { limits },
    );
  });

  it("返回值仅允许 nil 或 {at_ms,x,y} 有限数值；未知键/越界/NaN/元表均非法", async () => {
    const source = `
      function next_spawn(ctx)
        local m = ctx.params.mode
        if m == "nil" then return nil end
        if m == "empty" then return {} end
        if m == "missing" then return { x = 0.5, y = 0.5 } end
        if m == "str" then return "x" end
        if m == "num" then return 42 end
        if m == "bool" then return true end
        if m == "nan" then return { at_ms = 40, x = 0.0 / 0.0, y = 0.5 } end
        if m == "inf" then return { at_ms = 40, x = math.huge, y = 0.5 } end
        if m == "atnan" then return { at_ms = 0.0 / 0.0, x = 0.5, y = 0.5 } end
        if m == "xneg" then return { at_ms = 40, x = -0.01, y = 0.5 } end
        if m == "xover" then return { at_ms = 40, x = 1.01, y = 0.5 } end
        if m == "yover" then return { at_ms = 40, x = 0.5, y = 1.01 } end
        if m == "atneg" then return { at_ms = -1, x = 0.5, y = 0.5 } end
        if m == "atover" then return { at_ms = 900001, x = 0.5, y = 0.5 } end
        if m == "extra" then return { at_ms = 40, x = 0.5, y = 0.5, z = 1 } end
        if m == "numkey" then return { at_ms = 40, x = 0.5, y = 0.5, [1] = 1 } end
        if m == "nested" then return { at_ms = 40, x = { 1 }, y = 0.5 } end
        if m == "strnum" then return { at_ms = "40", x = 0.5, y = 0.5 } end
        return { at_ms = 40, x = 0.5, y = 0.5 }
      end
    `;
    const modes = [
      "empty", "missing", "str", "num", "bool", "nan", "inf", "atnan",
      "xneg", "xover", "yover", "atneg", "atover", "extra", "numkey", "nested", "strnum",
    ];
    for (const mode of modes) {
      await withSandbox(
        source,
        (sandbox) => {
          const result = sandbox.next(baseCtx());
          expect(result.kind, mode).toBe("error");
          if (result.kind === "error") expect(result.error.code, mode).toBe("invalid-output");
        },
        { params: { mode } },
      );
    }
    await withSandbox(source, (sandbox) => {
      expect(sandbox.next(baseCtx())).toEqual({ kind: "wait" });
    }, { params: { mode: "nil" } });
  });

  it("上下文校验拒绝非法快照（NaN、越界、过多靶点）", async () => {
    await withSandbox("function next_spawn(ctx) return nil end", (sandbox) => {
      const bad = [
        baseCtx({ timeMs: Number.NaN }),
        baseCtx({ width: 0 }),
        baseCtx({ remainingMs: -1 }),
        baseCtx({ crosshair: { x: Number.POSITIVE_INFINITY, y: 0 } }),
        baseCtx({ targets: [{ id: "t", x: 1.5, y: 0.5, radiusPx: 10, bornAtMs: 0 }] }),
        baseCtx({ lastSpawn: { x: -0.1, y: 0, atMs: 0 } }),
        baseCtx({ stats: { clicks: -1, hits: 0, misses: 0 } }),
      ];
      for (const ctx of bad) {
        const result = sandbox.next(ctx);
        expect(result.kind).toBe("error");
        if (result.kind === "error") expect(result.error.code).toBe("invalid-context");
      }
      const tooMany = Array.from({ length: 65 }, (_, i) => ({
        id: `t${i}`, x: 0.5, y: 0.5, radiusPx: 10, bornAtMs: 0,
      }));
      const result = sandbox.next(baseCtx({ targets: tooMany }));
      expect(result.kind).toBe("error");
      if (result.kind === "error") expect(result.error.code).toBe("invalid-context");
      expect(sandbox.next(baseCtx({ targets: [] }))).toEqual({ kind: "wait" });
    });
  });

  it("参数校验与合并：默认值+脚本参数、深度/大小/非有限值拒绝", () => {
    const limits = resolveLuaLimits();
    expect(validateLuaParams({ a: 1, b: { c: "x" } }, limits)).toBeNull();
    expect(validateLuaParams({ a: Number.NaN }, limits)?.code).toBe("invalid-params");
    expect(validateLuaParams({ a: undefined, f: () => 1 }, limits)?.code).toBe("invalid-params");
    expect(validateLuaParams({ a: { b: { c: { d: { e: { f: { g: { h: { i: 1 } } } } } } } } }, limits)?.code).toBe("invalid-params");
    expect(validateLuaParams({ big: "x".repeat(20_000) }, limits)?.code).toBe("invalid-params");
    const defaults = { region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, radiusPx: 120, nested: { a: 1, b: 2 }, list: [1, 2] };
    const supplied = { region: { w: 0.5 }, radiusPx: 240, nested: { b: 3 }, list: [9] };
    const merged = mergeLuaParams(defaults, supplied);
    expect(merged).toEqual({
      region: { cx: 0.5, cy: 0.5, w: 0.5, h: 1 },
      radiusPx: 240,
      nested: { a: 1, b: 3 },
      list: [9],
    });
    expect(defaults.region.w).toBe(1);
    expect(POSITION_PARAM_DEFAULTS.region.cx).toBe(0.5);
    expect(resolveLuaLimits({ memoryBytes: 1, instructionBudgetPerCall: 1, callTimeoutMs: 1 }).memoryBytes).toBe(256 * 1024);
    expect(resolveLuaLimits({ instructionBudgetPerCall: 1500 }).instructionBudgetPerCall).toBe(1000);
    expect(resolveLuaLimits({ instructionBudgetPerCall: 500_000_000 }).instructionBudgetPerCall).toBe(1_000_000);
  });
});

describe("lua client · Worker 协议、超时与过期响应", () => {
  class FakeWorker implements LuaWorkerLike {
    sent: unknown[] = [];
    terminated = false;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onerror: ((event: { message?: string; preventDefault?: () => void }) => void) | null = null;
    failPost = false;

    postMessage(message: unknown): void {
      if (this.failPost) throw new Error("post failed");
      this.sent.push(message);
    }

    terminate(): void {
      this.terminated = true;
    }

    emit(data: unknown): void {
      this.onmessage?.({ data });
    }

    error(message: string): void {
      this.onerror?.({ message, preventDefault: () => undefined });
    }

    last<T>(): T {
      return this.sent[this.sent.length - 1] as T;
    }
  }

  function trackWorker(fake: FakeWorker) {
    const created = Promise.withResolvers<void>();
    return {
      created: created.promise,
      createWorker: () => {
        created.resolve();
        return fake;
      },
    };
  }

  async function startRaw(fake: FakeWorker, extra: Partial<LuaScriptRunnerOptions> = {}) {
    const tracker = trackWorker(fake);
    const options: LuaScriptRunnerOptions = {
      ...extra,
      source: extra.source ?? "function next_spawn(ctx) return nil end",
      scriptId: extra.scriptId ?? "custom.lua",
      seed: extra.seed ?? 42,
      params: extra.params ?? {},
      createWorker: extra.createWorker ?? tracker.createWorker,
    };
    const started = startLuaScriptRunner(options);
    await tracker.created;
    const init = fake.sent[0] as Extract<LuaWorkerRequest, { type: "init" }>;
    return { started, init };
  }

  async function startReady(fake: FakeWorker, extra: Partial<LuaScriptRunnerOptions> = {}) {
    const { started, init } = await startRaw(fake, extra);
    fake.emit({ type: "ready", runId: init.runId });
    const result = await started;
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("start failed");
    return { runner: result.runner, scriptHash: result.scriptHash, init };
  }

  it("初始化 -> next(wait/spawn) -> dispose；携带 runId+seq 与脚本哈希", async () => {
    const fake = new FakeWorker();
    const source = "function next_spawn(ctx) return nil end";
    const { runner, scriptHash, init } = await startReady(fake, { source, runId: "round-7" });
    expect(runner.runId).toBe("round-7");
    expect(runner.scriptId).toBe("custom.lua");
    expect(init.runId).toBe("round-7");
    expect(init.limits.memoryBytes).toBe(8 * 1024 * 1024);
    expect(scriptHash).toBe(await hashLuaScript(source));
    expect(scriptHash).toMatch(/^[0-9a-f]{64}$/);

    const waitPromise = runner.next(baseCtx());
    const waitMsg = fake.last<Extract<LuaWorkerRequest, { type: "next" }>>();
    expect(waitMsg.type).toBe("next");
    expect(waitMsg.seq).toBe(1);
    expect(waitMsg.ctx.timeMs).toBe(1000);
    fake.emit({ type: "result", runId: "round-7", seq: 1, outcome: { kind: "wait" } });
    await expect(waitPromise).resolves.toEqual({ kind: "wait", runId: "round-7", seq: 1 });

    const spawnPromise = runner.next(baseCtx());
    fake.emit({
      type: "result", runId: "round-7", seq: 2,
      outcome: { kind: "spawn", intent: { atMs: 2000, x: 0.25, y: 0.75 } },
    });
    await expect(spawnPromise).resolves.toEqual({
      kind: "spawn", runId: "round-7", seq: 2, intent: { atMs: 2000, x: 0.25, y: 0.75 },
    });

    const pending = runner.next(baseCtx());
    runner.dispose();
    expect(fake.terminated).toBe(true);
    await expect(pending).resolves.toEqual({ kind: "stale", runId: "round-7", seq: 3 });
    await expect(runner.next(baseCtx())).resolves.toEqual({ kind: "stale", runId: "round-7", seq: 4 });
  });

  it("丢弃过期 runId / 过期 seq 的响应，只接受当前请求", async () => {
    const fake = new FakeWorker();
    const { runner } = await startReady(fake, { runId: "r1" });
    const pending = runner.next(baseCtx());
    fake.emit({ type: "result", runId: "other", seq: 1, outcome: { kind: "wait" } });
    fake.emit({ type: "result", runId: "r1", seq: 99, outcome: { kind: "wait" } });
    fake.emit({ type: "result", runId: "r1", seq: 1, outcome: { kind: "spawn", intent: { atMs: 500, x: 0.1, y: 0.2 } } });
    await expect(pending).resolves.toEqual({
      kind: "spawn", runId: "r1", seq: 1, intent: { atMs: 500, x: 0.1, y: 0.2 },
    });
  });

  it("并发 next 返回 busy，不打断在途请求", async () => {
    const fake = new FakeWorker();
    const { runner } = await startReady(fake);
    const first = runner.next(baseCtx());
    const busy = await runner.next(baseCtx());
    expect(busy.kind).toBe("error");
    if (busy.kind === "error") expect(busy.error.code).toBe("busy");
    expect(fake.sent.filter((m) => typeof m === "object" && m !== null && "type" in m && m.type === "next")).toHaveLength(1);
    fake.emit({ type: "result", runId: runner.runId, seq: 1, outcome: { kind: "wait" } });
    await expect(first).resolves.toEqual({ kind: "wait", runId: runner.runId, seq: 1 });
    const next = runner.next(baseCtx());
    fake.emit({ type: "result", runId: runner.runId, seq: 3, outcome: { kind: "wait" } });
    await expect(next).resolves.toEqual({ kind: "wait", runId: runner.runId, seq: 3 });
  });

  it("墙钟超时终止 Worker 并返回 timeout；错误结果或 Worker 崩溃同样终止", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const fake = new FakeWorker();
      const { runner } = await startReady(fake, { limits: { callTimeoutMs: 20 } });
      const pending = runner.next(baseCtx());
      await vi.advanceTimersByTimeAsync(20);
      const result = await pending;
      expect(result).toEqual({
        kind: "error", runId: runner.runId, seq: 1,
        error: { code: "timeout", message: "next_spawn 超过 20 ms" },
      });
      expect(fake.terminated).toBe(true);
      const after = await runner.next(baseCtx());
      expect(after.kind).toBe("error");
      if (after.kind === "error") expect(after.error.code).toBe("timeout");

      const fake2 = new FakeWorker();
      const ready2 = await startReady(fake2);
      const pending2 = ready2.runner.next(baseCtx());
      fake2.emit({
        type: "result", runId: ready2.runner.runId, seq: 1,
        outcome: { kind: "error", error: { code: "budget", message: "instruction budget exceeded" } },
      });
      await expect(pending2).resolves.toEqual({
        kind: "error", runId: ready2.runner.runId, seq: 1,
        error: { code: "budget", message: "instruction budget exceeded" },
      });
      expect(fake2.terminated).toBe(true);

      const fake3 = new FakeWorker();
      const ready3 = await startReady(fake3);
      const pending3 = ready3.runner.next(baseCtx());
      fake3.error("worker crashed");
      await expect(pending3).resolves.toEqual({
        kind: "error", runId: ready3.runner.runId, seq: 1,
        error: { code: "worker-error", message: "worker crashed" },
      });
      expect(fake3.terminated).toBe(true);
      fake3.emit({ type: "result", runId: ready3.runner.runId, seq: 1, outcome: { kind: "wait" } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("客户端再次校验生成意图，拒绝非有限/越界结果并终止 Worker", async () => {
    const fake = new FakeWorker();
    const { runner } = await startReady(fake);
    const pending = runner.next(baseCtx());
    fake.emit({
      type: "result", runId: runner.runId, seq: 1,
      outcome: { kind: "spawn", intent: { atMs: 100, x: 2, y: 0.5 } },
    });
    const result = await pending;
    expect(result.kind).toBe("error");
    if (result.kind === "error") expect(result.error.code).toBe("invalid-output");
    expect(fake.terminated).toBe(true);
  });

  it("初始化错误、初始化超时、Worker 创建/发送失败与参数/源码预检", async () => {
    const fake = new FakeWorker();
    const { started, init } = await startRaw(fake, { source: "bad syntax" });
    fake.emit({ type: "init-error", runId: init.runId, error: { code: "syntax", message: "bad" } });
    const failed = await started;
    expect(failed).toMatchObject({ ok: false, error: { code: "syntax", message: "bad" } });
    expect(fake.terminated).toBe(true);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let timedOut: LuaRunnerStartResult;
    try {
      const slow = new FakeWorker();
      const raw = await startRaw(slow, { limits: { initTimeoutMs: 100 } });
      await vi.advanceTimersByTimeAsync(100);
      timedOut = await raw.started;
      expect(slow.terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(timedOut).toMatchObject({ ok: false, error: { code: "timeout" } });

    const throwing = await startLuaScriptRunner({
      source: "function next_spawn() return nil end", scriptId: "x.lua", seed: 1, params: {},
      createWorker: () => { throw new Error("no worker"); },
    });
    expect(throwing).toMatchObject({ ok: false, error: { code: "worker-error" } });

    const oversized = await startLuaScriptRunner({
      source: "x".repeat(70_000), scriptId: "x.lua", seed: 1, params: {},
      createWorker: () => { throw new Error("should not be called"); },
    });
    expect(oversized).toMatchObject({ ok: false, error: { code: "source-too-large" }, scriptHash: "" });

    const badParams = await startLuaScriptRunner({
      source: "function next_spawn() return nil end", scriptId: "x.lua", seed: 1,
      params: { bad: Number.NaN }, createWorker: () => { throw new Error("should not be called"); },
    });
    expect(badParams).toMatchObject({ ok: false, error: { code: "invalid-params" } });

    const postFail = new FakeWorker();
    postFail.failPost = true;
    const failedPost = await startLuaScriptRunner({
      source: "function next_spawn() return nil end", scriptId: "x.lua", seed: 1, params: {},
      createWorker: () => postFail,
    });
    expect(failedPost).toMatchObject({ ok: false, error: { code: "worker-error" } });
    expect(postFail.terminated).toBe(true);
  });

  it("内置位置脚本 ID 自动合并共享默认参数；自定义脚本默认参数为空", async () => {
    const fake = new FakeWorker();
    const { init } = await startReady(fake, {
      scriptId: "uniform",
      params: { thresholdPx: 300 },
      paramDefaults: undefined,
    });
    expect(init.scriptId).toBe("uniform");
    expect(init.paramDefaults).toEqual(POSITION_PARAM_DEFAULTS);
    expect(init.params).toEqual({ thresholdPx: 300 });

    const fake2 = new FakeWorker();
    const custom = await startReady(fake2, { scriptId: "my-script.lua", paramDefaults: undefined });
    expect(custom.init.paramDefaults).toEqual({});
  });
});

