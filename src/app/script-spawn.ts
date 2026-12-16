/**
 * M24/M25 脚本出靶的纯辅助：拍点游标、生成意图边界与频率上限。
 * 会话状态机负责异步请求、单计划、迟到抑制、回退与记录；这里不碰 DOM/Worker。
 */

import type { LuaScriptError, LuaSpawnIntent } from "../model/types";

/** 脚本生成的最小时间间隔（ms）：低于此值的计划视为超频，触发 spawnerError 并回退。 */
export const SCRIPT_MIN_SPAWN_GAP_MS = 16;
/** 已排程计划到期时被卡顿拖过超过此值则丢弃不补发（ms）。 */
export const SCRIPT_PLAN_LATE_MS = 50;
/** 场上无靶且无未来拍点时，对“到达时已过期”的脚本答案最多立即重试几次；之后回退并提示。 */
export const SCRIPT_MAX_LATE_RETRIES = 2;
/** 单轮最长 900 秒（与 RoundLog V2 一致）。 */
export const SCRIPT_MAX_AT_MS = 900_000;
/** 与 Lua 运行时 `LUA_LIMITS.maxTargets` 一致：单次上下文最多携带的存活靶数。 */
export const SCRIPT_MAX_TARGETS = 64;
const TIME_EPS = 1e-6;

export interface ScriptBeatCursor {
  /** 重新从拍点表开头开始（每轮/重开）。 */
  reset(): void;
  /** 消费所有 <= elapsedMs 的拍点；返回本次是否有拍点被消费。 */
  advance(elapsedMs: number): boolean;
  /** 尚未消费的下一个拍点（相对局内 ms），无则 null。 */
  next(): number | null;
  /** 丢弃早于 minMs 的未消费拍点；返回是否跳过了拍点。 */
  skipBefore(minMs: number): boolean;
}

/** 相对拍点表：过滤非法值、排序副本，不修改传入数组。 */
export function createScriptBeatCursor(beats: readonly number[] | undefined): ScriptBeatCursor {
  const sorted = Array.isArray(beats)
    ? beats.filter((beat) => typeof beat === "number" && Number.isFinite(beat) && beat >= 0).sort((a, b) => a - b)
    : [];
  let index = 0;
  return {
    reset(): void {
      index = 0;
    },
    advance(elapsedMs: number): boolean {
      let advanced = false;
      while (index < sorted.length && sorted[index]! <= elapsedMs + TIME_EPS) {
        index++;
        advanced = true;
      }
      return advanced;
    },
    next(): number | null {
      return index < sorted.length ? sorted[index]! : null;
    },
    skipBefore(minMs: number): boolean {
      let skipped = false;
      while (index < sorted.length && sorted[index]! < minMs) {
        index++;
        skipped = true;
      }
      return skipped;
    },
  };
}

/** 单轮脚本生成总数上限：按 120 Hz 步进与最短间隔留余量，封顶 12 万。 */
export function scriptMaxSpawns(durationMs: number): number {
  if (!Number.isFinite(durationMs)) return 120_000;
  return Math.max(2, Math.min(120_000, Math.ceil(Math.max(0, durationMs) / 8) + 2));
}

/** 宿主边界校验：有限数值、at_ms ∈ [0, 900000]、x/y 归一化到 [0,1]。 */
export function validateScriptIntent(intent: unknown): LuaScriptError | null {
  if (typeof intent !== "object" || intent === null || Array.isArray(intent)) {
    return { code: "invalid-output", message: "脚本生成意图必须是对象" };
  }
  const value = intent as Record<string, unknown>;
  const { atMs, x, y } = value;
  if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0 || atMs > SCRIPT_MAX_AT_MS) {
    return { code: "invalid-output", message: `脚本 at_ms 必须在 [0, ${SCRIPT_MAX_AT_MS}] 内` };
  }
  if (typeof x !== "number" || !Number.isFinite(x) || x < 0 || x > 1
    || typeof y !== "number" || !Number.isFinite(y) || y < 0 || y > 1) {
    return { code: "invalid-output", message: "脚本 x/y 必须归一化到 [0,1]" };
  }
  return null;
}
