/**
 * M24 可选 Lua 出靶运行时公共入口（仅类型与主线程客户端；不导入 wasmoon）。
 * 集成方应在用户显式选择脚本后再动态导入本模块或 client.ts，默认训练路径零加载。
 */

import { hashLuaScript, startLuaScriptRunner } from "./client";
import { errorMessage, type LuaRunnerStartResult, type LuaScriptRunnerOptions } from "./protocol";
import {
  composePositionScript,
  loadBundledPositionScript,
  normalizePositionScriptId,
  POSITION_PARAM_DEFAULTS,
  POSITION_SCRIPT_IDS,
  POSITION_SCRIPT_PATHS,
  POSITION_MIN_LEAD_MS,
  positionScriptParams,
  type PositionScriptId,
  type PositionScriptParams,
} from "./position";

export * from "./protocol";
export { hashLuaScript, startLuaScriptRunner } from "./client";
export {
  composePositionScript,
  loadBundledPositionScript,
  normalizePositionScriptId,
  POSITION_MIN_LEAD_MS,
  POSITION_PARAM_DEFAULTS,
  POSITION_SCRIPT_IDS,
  POSITION_SCRIPT_PATHS,
  positionScriptParams,
};
export type { PositionScriptId, PositionScriptParams };

export interface BundledPositionRunnerOptions extends Omit<LuaScriptRunnerOptions, "source" | "scriptId"> {
  /** 仅测试/宿主注入；默认同源 fetch。 */
  fetchImpl?: (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
}

/** 读取内置位置脚本正文、拼接共享实现并启动专用 Worker。 */
export async function startBundledPositionScriptRunner(
  id: PositionScriptId,
  options: BundledPositionRunnerOptions,
): Promise<LuaRunnerStartResult> {
  let source: string;
  try {
    source = await loadBundledPositionScript(id, options.fetchImpl);
  } catch (error) {
    return { ok: false, error: { code: "runtime", message: errorMessage(error, "无法加载内置脚本") }, scriptHash: "" };
  }
  return startLuaScriptRunner({ ...options, source, scriptId: id });
}
