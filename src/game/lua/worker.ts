/**
 * 专用 Lua Worker 入口：只在用户显式选择脚本时按需实例化。
 * Wasmoon 的 glue.wasm 由 Vite 作为本地资源打包（?url），不请求任何远程/CDN 地址。
 */

import wasmUrl from "wasmoon/dist/glue.wasm?url";
import { LuaSandboxError, openLuaSandbox, type LuaSandbox } from "./sandbox";
import {
  errorMessage,
  mergeLuaParams,
  validateLuaParams,
  type LuaScriptError,
  type LuaWorkerRequest,
  type LuaWorkerResponse,
} from "./protocol";

interface WorkerScope {
  onmessage: ((event: { data: unknown }) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

const scope = globalThis as unknown as WorkerScope;

let sandbox: LuaSandbox | null = null;
let runId = "";

function toScriptError(error: unknown): LuaScriptError {
  if (error instanceof LuaSandboxError) return error.error;
  return { code: "worker-error", message: errorMessage(error, "Lua Worker 内部错误") };
}

function post(message: LuaWorkerResponse): void {
  scope.postMessage(message);
}

function destroySandbox(): void {
  if (!sandbox) return;
  try {
    sandbox.destroy();
  } catch {
    /* Worker 即将释放；销毁失败不覆盖主错误 */
  }
  sandbox = null;
}

async function handleInit(msg: Extract<LuaWorkerRequest, { type: "init" }>): Promise<void> {
  runId = msg.runId;
  destroySandbox();
  const defaultsError = validateLuaParams(msg.paramDefaults, msg.limits);
  const paramsError = validateLuaParams(msg.params, msg.limits);
  const merged = mergeLuaParams(msg.paramDefaults, msg.params);
  const mergedError = defaultsError ?? paramsError ?? validateLuaParams(merged, msg.limits);
  if (mergedError) {
    post({ type: "init-error", runId, error: mergedError });
    return;
  }
  try {
    sandbox = await openLuaSandbox({
      wasmLocation: wasmUrl,
      source: msg.source,
      scriptId: msg.scriptId,
      seed: msg.seed,
      params: merged,
      limits: msg.limits,
    });
    if (msg.runId !== runId) {
      // 初始化期间已被更新的局替换：丢弃新沙箱，不发布 ready。
      destroySandbox();
      return;
    }
    post({ type: "ready", runId });
  } catch (error) {
    post({ type: "init-error", runId, error: toScriptError(error) });
  }
}

function handleMessage(raw: unknown): void {
  if (typeof raw !== "object" || raw === null || !("type" in raw)) return;
  const msg = raw as LuaWorkerRequest;
  if (msg.type === "init") {
    void handleInit(msg);
    return;
  }
  if (msg.type === "next") {
    if (msg.runId !== runId || !sandbox) {
      post({
        type: "result",
        runId: msg.runId,
        seq: msg.seq,
        outcome: { kind: "error", error: { code: "disposed", message: "Lua 沙箱不可用" } },
      });
      return;
    }
    const outcome = sandbox.next(msg.ctx);
    post({ type: "result", runId: msg.runId, seq: msg.seq, outcome });
    if (outcome.kind === "error") {
      // 程序/超限/非法输出后释放本局状态；客户端同时会终止 Worker。
      destroySandbox();
    }
    return;
  }
  if (msg.type === "dispose") {
    destroySandbox();
    scope.close();
  }
}

scope.onmessage = (event) => {
  try {
    handleMessage(event.data);
  } catch (error) {
    const scriptError = toScriptError(error);
    const data = event.data as Partial<LuaWorkerRequest> | null;
    if (data?.type === "next" && typeof data.seq === "number") {
      post({ type: "result", runId: data.runId ?? runId, seq: data.seq, outcome: { kind: "error", error: scriptError } });
    } else {
      post({ type: "init-error", runId: data?.runId ?? runId, error: scriptError });
    }
    destroySandbox();
  }
};
