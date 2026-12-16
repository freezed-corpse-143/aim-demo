/**
 * M25 内置位置脚本：元数据、共享默认参数、SpawnerConfig.placement 映射与拼接加载。
 * public/scripts/<id>.lua 只保存各策略正文；共享定位/约束实现在 position-common.ts，
 * 加载时拼接为一个 Lua chunk，避免六份复制与漂移。
 */

import type { SpawnerConfig } from "../../model/types";
import { POSITION_COMMON_SOURCE } from "./position-common";

export const POSITION_SCRIPT_IDS = ["uniform", "center", "circle", "x", "y", "distance"] as const;
export type PositionScriptId = (typeof POSITION_SCRIPT_IDS)[number];

export const POSITION_SCRIPT_PATHS: Record<PositionScriptId, string> = {
  uniform: "/scripts/uniform.lua",
  center: "/scripts/center.lua",
  circle: "/scripts/circle.lua",
  x: "/scripts/x.lua",
  y: "/scripts/y.lua",
  distance: "/scripts/distance.lua",
};

/** 内置脚本保证的出靶提前量下限（ms）：Worker 往返异步，不接受 at_ms = time_ms。 */
export const POSITION_MIN_LEAD_MS = 32;

/**
 * 内置位置脚本读取的唯一参数形状（旧字段别名不再支持）：
 * - region：归一化生成区域 {cx,cy,w,h}，与 SpawnerConfig.placement.region 同义
 * - minDistancePx：与存活靶最小距离（CSS px）
 * - radiusPx：circle 中心圆半径（CSS px）
 * - thresholdPx：x/y/distance 与上一生成靶的阈值（CSS px）
 * - 可选定时参数：intervalMs / delayMs / leadMs（见 docs/architecture/lua-runtime.md）
 */
export type PositionScriptParams = {
  region: { cx: number; cy: number; w: number; h: number };
  minDistancePx: number;
  radiusPx: number;
  thresholdPx: number;
};

export const POSITION_PARAM_DEFAULTS: PositionScriptParams = {
  region: { cx: 0.5, cy: 0.5, w: 1, h: 1 },
  minDistancePx: 0,
  radiusPx: 120,
  thresholdPx: 200,
};

/** 严格匹配裸 ID（uniform / center / circle / x / y / distance），不匹配路径或大写扩展名。 */
export function isPositionScriptId(scriptId: string): scriptId is PositionScriptId {
  return (POSITION_SCRIPT_IDS as readonly string[]).includes(scriptId);
}

/** 仅用于把精确的内置文件名（如 uniform.lua）归一化为裸 ID；拒绝路径与其它形式。 */
export function normalizePositionScriptId(fileName: string): PositionScriptId | null {
  const trimmed = fileName.trim();
  if (isPositionScriptId(trimmed)) return trimmed;
  const match = /^([a-z]+)\.lua$/.exec(trimmed);
  if (!match) return null;
  const id = match[1] as PositionScriptId;
  return isPositionScriptId(id) ? id : null;
}

/** 把 SpawnerConfig.placement 映射为内置位置脚本参数（供 Worker 快照合并默认值）。 */
export function positionScriptParams(placement: SpawnerConfig["placement"]): PositionScriptParams {
  let threshold = POSITION_PARAM_DEFAULTS.thresholdPx;
  if (placement.strategy === "x" && placement.maxDeltaXPx !== undefined) threshold = placement.maxDeltaXPx;
  else if (placement.strategy === "y" && placement.maxDeltaYPx !== undefined) threshold = placement.maxDeltaYPx;
  else if (placement.strategy === "distance" && placement.maxDistancePx !== undefined) threshold = placement.maxDistancePx;
  return {
    region: {
      cx: placement.region.cx,
      cy: placement.region.cy,
      w: placement.region.w,
      h: placement.region.h,
    },
    minDistancePx: placement.minDistancePx,
    radiusPx: placement.circleRadiusPx ?? POSITION_PARAM_DEFAULTS.radiusPx,
    thresholdPx: threshold,
  };
}

export function composePositionScript(id: PositionScriptId, body: string): string {
  return `${POSITION_COMMON_SOURCE}\n${body.trimEnd()}\n`;
}

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** 从同源固定路径读取策略正文并拼接共享实现；不接受任意 URL。 */
export async function loadBundledPositionScript(
  id: PositionScriptId,
  fetchImpl: FetchLike = (url) => fetch(url),
): Promise<string> {
  if (!isPositionScriptId(id)) throw new Error(`不是内置位置脚本 ID：${String(id)}`);
  const response = await fetchImpl(POSITION_SCRIPT_PATHS[id]);
  if (!response.ok) throw new Error(`无法加载内置脚本 ${id}（HTTP ${response.status}）`);
  return composePositionScript(id, await response.text());
}
