/**
 * M24 可选 Lua 出靶运行时：主线程客户端 / Worker / 沙箱共享的协议、类型与上限。
 * 纯 TypeScript，不导入 DOM、Node 或 wasmoon；默认训练路径不会加载本目录。
 * Lua 共享契约类型来自 src/model/types.ts，这里只做转出与运行时校验。
 */

import type {
  LuaContextInput,
  LuaErrorCode,
  LuaLastHit,
  LuaLastSpawn,
  LuaNextResult,
  LuaScriptError,
  LuaScriptRunner,
  LuaSpawnIntent,
  LuaStats,
  LuaTargetInput,
  LuaVec2,
} from "../../model/types";

export type {
  LuaContextInput,
  LuaErrorCode,
  LuaLastHit,
  LuaLastSpawn,
  LuaNextResult,
  LuaScriptError,
  LuaScriptRunner,
  LuaSpawnIntent,
  LuaStats,
  LuaTargetInput,
  LuaVec2,
} from "../../model/types";

export const LUA_LIMITS = {
  /** 脚本源码 UTF-8 字节上限。 */
  maxSourceBytes: 64 * 1024,
  /** 合并后脚本参数 JSON 的字节、深度与节点上限。 */
  maxParamsBytes: 16 * 1024,
  maxParamsDepth: 8,
  maxParamsNodes: 4096,
  /** 单次 next_spawn 上下文最多携带的存活靶数。 */
  maxTargets: 64,
  /** 单轮最长 900 秒（见 training-core §4），at_ms 不允许越过。 */
  maxAtMs: 900_000,
  /** Lua 分配器硬上限（字节）；超出返回 NULL，由 Lua 抛 memory 错误。 */
  memoryBytes: 8 * 1024 * 1024,
  /** 单次调用与整局累计的 VM 指令预算（按 hookInterval 向下取整）。 */
  instructionBudgetPerCall: 100_000,
  instructionBudgetTotal: 2_000_000,
  /** Lua count hook 每多少条指令检查一次；预算必须是它的整数倍。 */
  hookInterval: 1_000,
  /** 主线程墙钟：单次 next_spawn 超时后终止 Worker。 */
  callTimeoutMs: 500,
  /** 主线程墙钟：Worker 加载 wasm 与脚本初始化的超时。 */
  initTimeoutMs: 5_000,
} as const;

export interface LuaEffectiveLimits {
  maxSourceBytes: number;
  maxParamsBytes: number;
  maxParamsDepth: number;
  maxParamsNodes: number;
  maxTargets: number;
  maxAtMs: number;
  memoryBytes: number;
  instructionBudgetPerCall: number;
  instructionBudgetTotal: number;
  hookInterval: number;
  callTimeoutMs: number;
  initTimeoutMs: number;
}

export interface LuaLimitOverrides {
  /** 256 KiB–16 MiB（默认 8 MiB）。 */
  memoryBytes?: number;
  /** 1 000–1 000 000（默认 100 000）。 */
  instructionBudgetPerCall?: number;
  /** 1 000–10 000 000（默认 2 000 000）。 */
  instructionBudgetTotal?: number;
  /** 10–5 000 ms（默认 500 ms）。 */
  callTimeoutMs?: number;
  /** 100–20 000 ms（默认 5 000 ms）。 */
  initTimeoutMs?: number;
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/** 把调用方覆盖值夹取到安全范围；结构上限不允许放宽。 */
export function resolveLuaLimits(overrides: LuaLimitOverrides = {}): LuaEffectiveLimits {
  const hookInterval = LUA_LIMITS.hookInterval;
  const roundBudget = (v: number | undefined, fallback: number, max: number): number => {
    const clamped = clampInt(v, fallback, hookInterval, max);
    return Math.floor(clamped / hookInterval) * hookInterval;
  };
  const memoryBytes = clampInt(overrides.memoryBytes, LUA_LIMITS.memoryBytes, 256 * 1024, 16 * 1024 * 1024);
  const perCall = roundBudget(overrides.instructionBudgetPerCall, LUA_LIMITS.instructionBudgetPerCall, 1_000_000);
  const total = roundBudget(overrides.instructionBudgetTotal, LUA_LIMITS.instructionBudgetTotal, 10_000_000);
  return {
    maxSourceBytes: LUA_LIMITS.maxSourceBytes,
    maxParamsBytes: LUA_LIMITS.maxParamsBytes,
    maxParamsDepth: LUA_LIMITS.maxParamsDepth,
    maxParamsNodes: LUA_LIMITS.maxParamsNodes,
    maxTargets: LUA_LIMITS.maxTargets,
    maxAtMs: LUA_LIMITS.maxAtMs,
    memoryBytes,
    instructionBudgetPerCall: perCall,
    instructionBudgetTotal: Math.max(hookInterval, total),
    hookInterval,
    callTimeoutMs: clampInt(overrides.callTimeoutMs, LUA_LIMITS.callTimeoutMs, 10, 5_000),
    initTimeoutMs: clampInt(overrides.initTimeoutMs, LUA_LIMITS.initTimeoutMs, 100, 20_000),
  };
}

export type LuaNextOutcome =
  | { kind: "spawn"; intent: LuaSpawnIntent }
  | { kind: "wait" }
  | { kind: "error"; error: LuaScriptError };

export type LuaRunnerStartResult =
  | { ok: true; runner: LuaScriptRunner; scriptHash: string }
  | { ok: false; error: LuaScriptError; scriptHash: string };

export interface LuaScriptRunnerOptions {
  /** 完整 Lua 源码（内置位置脚本须经 compose/loadBundledPositionScript 拼接公共部分）。 */
  source: string;
  scriptId: string;
  runId?: string;
  seed: number;
  /** 脚本参数；与 paramDefaults 在 Worker 内合并（supplied 覆盖 defaults，region 深合并）。 */
  params?: Readonly<Record<string, unknown>>;
  /** 共享默认参数；缺省时内置位置脚本自动使用 POSITION_PARAM_DEFAULTS。 */
  paramDefaults?: Readonly<Record<string, unknown>>;
  limits?: LuaLimitOverrides;
  /** 仅测试注入；默认创建专用 module Worker。 */
  createWorker?: () => LuaWorkerLike;
}

export interface LuaWorkerLike {
  postMessage(message: unknown): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: { message?: string; preventDefault?: () => void }) => void) | null;
}

export type LuaWorkerRequest =
  | {
      type: "init";
      runId: string;
      scriptId: string;
      source: string;
      seed: number;
      params: Record<string, unknown>;
      paramDefaults: Record<string, unknown>;
      limits: LuaEffectiveLimits;
    }
  | { type: "next"; runId: string; seq: number; ctx: LuaContextInput }
  | { type: "dispose"; runId: string };

export type LuaWorkerResponse =
  | { type: "ready"; runId: string }
  | { type: "init-error"; runId: string; error: LuaScriptError }
  | { type: "result"; runId: string; seq: number; outcome: LuaNextOutcome };

const encoder = new TextEncoder();

export function utf8Bytes(text: string): Uint8Array {
  return encoder.encode(text);
}

export function utf8ByteLength(text: string): number {
  return encoder.encode(text).length;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function errorMessage(error: unknown, fallback: string): string {
  const text = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  return (text || fallback).slice(0, 600);
}

/**
 * 合并默认参数与脚本参数：普通对象递归合并，数组与其他值整体替换；
 * 不修改入参，返回新对象。调用前应先用 validateLuaParams 校验两者。
 */
export function mergeLuaParams(
  defaults?: Readonly<Record<string, unknown>>,
  params?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const copy = (source: Readonly<Record<string, unknown>> | undefined, target: Record<string, unknown>, depth: number) => {
    if (!source || depth > LUA_LIMITS.maxParamsDepth + 1) return;
    for (const key of Object.keys(source)) {
      const value = source[key];
      if (value === undefined) continue;
      if (isPlainObject(value)) {
        const nested = target[key];
        const base = isPlainObject(nested) ? { ...nested } : {};
        target[key] = base;
        copy(value, base, depth + 1);
      } else {
        target[key] = Array.isArray(value) ? value.slice() : value;
      }
    }
  };
  copy(defaults, out, 0);
  const merge = (source: Readonly<Record<string, unknown>> | undefined, target: Record<string, unknown>, depth: number) => {
    if (!source || depth > LUA_LIMITS.maxParamsDepth + 1) return;
    for (const key of Object.keys(source)) {
      const value = source[key];
      if (value === undefined) continue;
      const existing = target[key];
      if (isPlainObject(value)) {
        const base = isPlainObject(existing) ? existing : {};
        target[key] = base;
        merge(value, base, depth + 1);
      } else {
        target[key] = Array.isArray(value) ? value.slice() : value;
      }
    }
  };
  merge(params, out, 0);
  return out;
}

/** 校验 ctx.params 必须是有限、无环、有大小/深度上限的 JSON 数据。 */
export function validateLuaParams(value: unknown, limits: LuaEffectiveLimits): LuaScriptError | null {
  if (value === undefined) return null;
  if (!isPlainObject(value)) return { code: "invalid-params", message: "params 必须是 JSON 对象" };
  let bytes = 0;
  let nodes = 0;
  let failure: LuaScriptError | null = null;
  const fail = (message: string): void => {
    if (!failure) failure = { code: "invalid-params", message };
  };
  const visit = (v: unknown, depth: number, keyCost: number): void => {
    if (failure) return;
    if (depth > limits.maxParamsDepth) return fail("params 嵌套过深");
    nodes++;
    if (nodes > limits.maxParamsNodes) return fail("params 项数过多");
    bytes += keyCost + 1;
    if (bytes > limits.maxParamsBytes) return fail("params 超过大小上限");
    if (v === null || typeof v === "boolean") {
      bytes += 4;
    } else if (typeof v === "number") {
      if (!Number.isFinite(v)) return fail("params 不能包含非有限数值");
      bytes += 12;
    } else if (typeof v === "string") {
      const size = utf8ByteLength(v) + 2;
      bytes += size;
      if (bytes > limits.maxParamsBytes) fail("params 超过大小上限");
    } else if (Array.isArray(v)) {
      if (v.length > limits.maxParamsNodes) return fail("params 数组过长");
      for (let i = 0; i < v.length; i++) visit(v[i], depth + 1, String(i).length + 2);
    } else if (isPlainObject(v)) {
      for (const key of Object.keys(v)) {
        const entry = v[key];
        if (entry === undefined) continue;
        if (typeof key !== "string" || key.length > 256) return fail("params 键不合法");
        visit(entry, depth + 1, key.length + 3);
        if (failure) return;
      }
    } else {
      fail("params 只能包含 JSON 数据");
    }
    if (bytes > limits.maxParamsBytes) fail("params 超过大小上限");
  };
  visit(value, 0, 0);
  return failure;
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function unitNumber(value: unknown): value is number {
  return finiteNumber(value) && value >= 0 && value <= 1;
}

function nonNegative(value: unknown): value is number {
  return finiteNumber(value) && value >= 0;
}

function isVec(v: unknown): v is LuaVec2 {
  return isPlainObject(v) && finiteNumber(v.x) && finiteNumber(v.y);
}

/** 校验主线程传入的上下文快照；Lua 脚本永远无法直接构造该对象。 */
export function validateLuaContext(ctx: unknown, limits: LuaEffectiveLimits): LuaScriptError | null {
  const bad = (message: string): LuaScriptError => ({ code: "invalid-context", message });
  if (!isPlainObject(ctx)) return bad("上下文必须是对象");
  if (!nonNegative(ctx.timeMs)) return bad("timeMs 必须是非负有限数");
  if (ctx.remainingMs !== null && !nonNegative(ctx.remainingMs)) return bad("remainingMs 必须为 null 或非负有限数");
  if (ctx.nextBeatMs !== null && !finiteNumber(ctx.nextBeatMs)) return bad("nextBeatMs 必须为 null 或有限数");
  if (!finiteNumber(ctx.width) || !finiteNumber(ctx.height) || ctx.width <= 0 || ctx.height <= 0
    || ctx.width > 100_000 || ctx.height > 100_000) {
    return bad("width/height 必须是正的有限 CSS px");
  }
  if (!isVec(ctx.crosshair)) return bad("crosshair 必须是 {x,y}");
  if (!Array.isArray(ctx.targets) || ctx.targets.length > limits.maxTargets) return bad("targets 过多或不是数组");
  for (const target of ctx.targets) {
    if (!isPlainObject(target)) return bad("targets 项必须是对象");
    if (typeof target.id !== "string" || target.id.length === 0 || target.id.length > 64) return bad("target.id 必须是短字符串");
    if (!unitNumber(target.x) || !unitNumber(target.y)) return bad("target.x/y 必须归一化到 [0,1]");
    if (!nonNegative(target.radiusPx) || !nonNegative(target.bornAtMs)) return bad("target.radiusPx/bornAtMs 无效");
  }
  if (ctx.lastSpawn !== null) {
    if (!isPlainObject(ctx.lastSpawn) || !unitNumber(ctx.lastSpawn.x) || !unitNumber(ctx.lastSpawn.y)
      || !nonNegative(ctx.lastSpawn.atMs)) {
      return bad("lastSpawn 无效");
    }
  }
  if (ctx.lastHit !== null) {
    if (!isPlainObject(ctx.lastHit) || !unitNumber(ctx.lastHit.x) || !unitNumber(ctx.lastHit.y)
      || !nonNegative(ctx.lastHit.rtMs)) {
      return bad("lastHit 无效");
    }
  }
  if (!isPlainObject(ctx.stats) || !nonNegative(ctx.stats.clicks) || !nonNegative(ctx.stats.hits) || !nonNegative(ctx.stats.misses)) {
    return bad("stats 无效");
  }
  return null;
}
