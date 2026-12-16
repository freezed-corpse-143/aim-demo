/**
 * 主线程 Lua 脚本运行器：按需创建专用 Worker，负责初始化/调用超时、过期响应丢弃与 Worker 释放。
 * 默认训练路径不导入也不创建本模块的 Worker；只有调用 startLuaScriptRunner 才加载 wasmoon。
 */

import {
  errorMessage,
  isPlainObject,
  mergeLuaParams,
  resolveLuaLimits,
  utf8Bytes,
  validateLuaParams,
  type LuaContextInput,
  type LuaEffectiveLimits,
  type LuaErrorCode,
  type LuaNextOutcome,
  type LuaNextResult,
  type LuaRunnerStartResult,
  type LuaScriptError,
  type LuaScriptRunner,
  type LuaScriptRunnerOptions,
  type LuaWorkerLike,
  type LuaWorkerRequest,
  type LuaWorkerResponse,
} from "./protocol";
import { isPositionScriptId, POSITION_PARAM_DEFAULTS } from "./position";

export async function hashLuaScript(source: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("WebCrypto 不可用，无法计算脚本哈希");
  const digest = await subtle.digest("SHA-256", utf8Bytes(source) as unknown as BufferSource);
  let hex = "";
  for (const byte of new Uint8Array(digest)) hex += byte.toString(16).padStart(2, "0");
  return hex;
}

let runCounter = 0;

function nextRunId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `lua-${uuid}`;
  runCounter += 1;
  return `lua-${Date.now().toString(36)}-${runCounter.toString(36)}`;
}

function normalizeError(value: unknown, fallbackCode: LuaErrorCode, fallbackMessage: string): LuaScriptError {
  if (isPlainObject(value) && typeof value.code === "string" && typeof value.message === "string") {
    return { code: value.code as LuaErrorCode, message: value.message.slice(0, 600) };
  }
  return { code: fallbackCode, message: fallbackMessage };
}

function validateIntent(value: unknown, limits: LuaEffectiveLimits): { ok: true; atMs: number; x: number; y: number } | { ok: false } {
  if (!isPlainObject(value)) return { ok: false };
  const { atMs, x, y } = value;
  if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0 || atMs > limits.maxAtMs) return { ok: false };
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 1) return { ok: false };
  if (typeof y !== "number" || !Number.isFinite(y) || y < 0 || y > 1) return { ok: false };
  return { ok: true, atMs, x, y };
}

interface Pending {
  seq: number;
  resolve: (result: LuaNextResult) => void;
  timer?: number;
}

export async function startLuaScriptRunner(options: LuaScriptRunnerOptions): Promise<LuaRunnerStartResult> {
  const limits = resolveLuaLimits(options.limits);
  if (typeof options.source !== "string") {
    return { ok: false, error: { code: "runtime", message: "脚本源码必须是字符串" }, scriptHash: "" };
  }
  const sourceBytes = utf8Bytes(options.source);
  if (sourceBytes.length > limits.maxSourceBytes) {
    return {
      ok: false,
      error: { code: "source-too-large", message: `脚本源码超过 ${limits.maxSourceBytes} 字节上限` },
      scriptHash: "",
    };
  }
  let scriptHash: string;
  try {
    scriptHash = await hashLuaScript(options.source);
  } catch (error) {
    return { ok: false, error: { code: "worker-error", message: errorMessage(error, "无法计算脚本哈希") }, scriptHash: "" };
  }

  const scriptId = options.scriptId;
  const defaults = options.paramDefaults ?? (isPositionScriptId(scriptId) ? POSITION_PARAM_DEFAULTS : {});
  const params = options.params ?? {};
  const paramsError = validateLuaParams(params, limits) ?? validateLuaParams(defaults, limits)
    ?? validateLuaParams(mergeLuaParams(defaults, params), limits);
  if (paramsError) return { ok: false, error: paramsError, scriptHash };

  const runId = typeof options.runId === "string" && options.runId.length > 0 ? options.runId : nextRunId();
  let worker: LuaWorkerLike;
  try {
    worker = options.createWorker
      ? options.createWorker()
      : (new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "aim-lua" }) as unknown as LuaWorkerLike);
  } catch (error) {
    return { ok: false, error: { code: "worker-error", message: errorMessage(error, "无法创建 Lua Worker") }, scriptHash };
  }

  let disposed = false;
  let failed: LuaScriptError | null = null;
  let terminated = false;
  let pending: Pending | null = null;
  let seq = 0;
  let phase: "init" | "running" | "done" = "init";
  let settleInit: ((result: { ok: true } | { ok: false; error: LuaScriptError }) => void) | null = null;

  const terminate = (): void => {
    if (terminated) return;
    terminated = true;
    worker.onmessage = null;
    worker.onerror = null;
    try {
      worker.terminate();
    } catch {
      /* Worker 已停止 */
    }
  };

  const handleMessage = (data: unknown): void => {
    if (!isPlainObject(data)) return;
    const msg = data as Partial<LuaWorkerResponse> & { type?: string };
    if (msg.runId !== runId) return; // 丢弃过期局响应
    if (msg.type === "ready") {
      if (phase === "init" && settleInit) settleInit({ ok: true });
      return;
    }
    if (msg.type === "init-error") {
      if (phase === "init" && settleInit) {
        settleInit({ ok: false, error: normalizeError(msg.error, "worker-error", "Lua 初始化失败") });
      }
      return;
    }
    if (msg.type !== "result" || phase !== "running") return;
    if (!pending || msg.seq !== pending.seq) return; // 丢弃过期/已取消序号
    const entry = pending;
    pending = null;
    clearTimeout(entry.timer);
    const outcome = msg.outcome as LuaNextOutcome | undefined;
    if (outcome?.kind === "spawn") {
      const intent = validateIntent(outcome.intent, limits);
      if (!intent.ok) {
        const error: LuaScriptError = { code: "invalid-output", message: "生成意图未通过宿主边界校验" };
        failed = error;
        terminate();
        entry.resolve({ kind: "error", runId, seq: entry.seq, error });
        return;
      }
      entry.resolve({ kind: "spawn", runId, seq: entry.seq, intent: { atMs: intent.atMs, x: intent.x, y: intent.y } });
      return;
    }
    if (outcome?.kind === "wait") {
      entry.resolve({ kind: "wait", runId, seq: entry.seq });
      return;
    }
    if (outcome?.kind === "error") {
      const error = normalizeError(outcome.error, "worker-error", "Lua 脚本错误");
      failed = error;
      terminate();
      entry.resolve({ kind: "error", runId, seq: entry.seq, error });
      return;
    }
    const error: LuaScriptError = { code: "worker-error", message: "Lua Worker 返回了未知结果" };
    failed = error;
    terminate();
    entry.resolve({ kind: "error", runId, seq: entry.seq, error });
  };

  const handleWorkerError = (event: { message?: string; preventDefault?: () => void }): void => {
    event.preventDefault?.();
    const error: LuaScriptError = { code: "worker-error", message: event.message || "Lua Worker 异常" };
    if (phase === "init") {
      if (settleInit) settleInit({ ok: false, error });
      return;
    }
    if (pending) {
      const entry = pending;
      pending = null;
      clearTimeout(entry.timer);
      failed = error;
      terminate();
      entry.resolve({ kind: "error", runId, seq: entry.seq, error });
      return;
    }
    failed = error;
    terminate();
  };

  worker.onmessage = (event) => handleMessage(event.data);
  worker.onerror = handleWorkerError;

  const initDeferred = Promise.withResolvers<{ ok: true } | { ok: false; error: LuaScriptError }>();
  let initSettled = false;
  let initTimer: number | undefined;
  const settleInitResult = (result: { ok: true } | { ok: false; error: LuaScriptError }): void => {
    if (initSettled) return;
    initSettled = true;
    clearTimeout(initTimer);
    settleInit = null;
    initDeferred.resolve(result);
  };
  settleInit = settleInitResult;
  initTimer = setTimeout(() => {
    settleInitResult({ ok: false, error: { code: "timeout", message: `Lua 初始化超过 ${limits.initTimeoutMs} ms` } });
    phase = "done";
    terminate();
  }, limits.initTimeoutMs) as unknown as number;
  const init: LuaWorkerRequest = {
    type: "init",
    runId,
    scriptId,
    source: options.source,
    seed: Number.isFinite(options.seed) ? Math.trunc(options.seed) : 0,
    params: params as Record<string, unknown>,
    paramDefaults: defaults as Record<string, unknown>,
    limits,
  };
  try {
    worker.postMessage(init);
  } catch (error) {
    settleInitResult({ ok: false, error: { code: "worker-error", message: errorMessage(error, "无法初始化 Lua Worker") } });
    terminate();
  }
  const initResult = await initDeferred.promise;

  if (!initResult.ok) {
    phase = "done";
    terminate();
    return { ok: false, error: initResult.error, scriptHash };
  }
  phase = "running";

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    phase = "done";
    if (pending) {
      const entry = pending;
      pending = null;
      clearTimeout(entry.timer);
      terminate();
      entry.resolve({ kind: "stale", runId, seq: entry.seq });
      return;
    }
    terminate();
  };

  const runner: LuaScriptRunner = {
    runId,
    scriptId,
    scriptHash,
    next(ctx: LuaContextInput): Promise<LuaNextResult> {
      const mySeq = ++seq;
      if (disposed) return Promise.resolve({ kind: "stale", runId, seq: mySeq });
      if (failed) return Promise.resolve({ kind: "error", runId, seq: mySeq, error: failed });
      if (pending) {
        return Promise.resolve({
          kind: "error",
          runId,
          seq: mySeq,
          error: { code: "busy", message: "上一次 next_spawn 尚未结束" },
        });
      }
      const deferred = Promise.withResolvers<LuaNextResult>();
      const entry: Pending = { seq: mySeq, resolve: deferred.resolve };
      pending = entry;
      entry.timer = setTimeout(() => {
        if (pending !== entry) return;
        pending = null;
        const error: LuaScriptError = { code: "timeout", message: `next_spawn 超过 ${limits.callTimeoutMs} ms` };
        failed = error;
        terminate();
        entry.resolve({ kind: "error", runId, seq: mySeq, error });
      }, limits.callTimeoutMs) as unknown as number;
      try {
        const msg: LuaWorkerRequest = { type: "next", runId, seq: mySeq, ctx };
        worker.postMessage(msg);
      } catch (error) {
        if (pending !== entry) return deferred.promise;
        pending = null;
        clearTimeout(entry.timer);
        const sendError: LuaScriptError = { code: "worker-error", message: errorMessage(error, "无法发送 next_spawn") };
        failed = sendError;
        terminate();
        entry.resolve({ kind: "error", runId, seq: mySeq, error: sendError });
      }
      return deferred.promise;
    },
    dispose,
  };
  return { ok: true, runner, scriptHash };
}
