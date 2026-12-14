/** 自动出靶提前量：只接受人类可用的反应区间，避免长存活靶把均值拉飞。 */
export const REACTION_MIN_MS = 80;
export const REACTION_MAX_MS = 3000;
export const AUTO_LEAD_MIN_MS = 80;
export const AUTO_LEAD_MAX_MS = 1000;
export const DEFAULT_AUTO_LEAD_MS = 280;

/** 非法或明显异常的反应时间返回 null，不参与均值。 */
export function validReactionMs(value: number): number | null {
  if (!Number.isFinite(value) || value < REACTION_MIN_MS || value > REACTION_MAX_MS) return null;
  return value;
}

/** 取前 limit 个有效反应时间的均值；没有有效样本时 null。 */
export function averageReactionMs(values: Iterable<number>, limit = 100): number | null {
  let sum = 0;
  let count = 0;
  for (const value of values) {
    const valid = validReactionMs(value);
    if (valid === null) continue;
    sum += valid;
    if (++count === limit) break;
  }
  return count === 0 ? null : sum / count;
}

/** 自动提前量钳制；非有限值返回 null，交由调用方决定 fallback。 */
export function clampAutoLeadMs(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  return Math.min(AUTO_LEAD_MAX_MS, Math.max(AUTO_LEAD_MIN_MS, Math.round(value)));
}

/** 有均值用均值，否则用 fallback，再统一钳制。 */
export function autoLeadMs(average: number | null, fallback = DEFAULT_AUTO_LEAD_MS): number {
  return clampAutoLeadMs(average ?? fallback) ?? DEFAULT_AUTO_LEAD_MS;
}
