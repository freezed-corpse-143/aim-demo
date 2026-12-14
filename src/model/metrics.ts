import type { Round, RoundStats } from "./types";

/**
 * 旧局缺失 misses 时的推断：只有 afterHit 且没有会到期计漏的靶才能确认 0。
 * interval/music 在局末会把剩余靶计漏（session.finish），旧记录无法还原，返回 null。
 */
export function deriveMisses(round: Pick<Round, "misses" | "spawner">): number | null {
  if (round.misses !== undefined) return round.misses;
  if (round.spawner.timing.mode !== "afterHit") return null;
  return round.spawner.targets.some((target) => target.countsAsMiss && target.lifetimeMs !== null)
    ? null
    : 0;
}

/** 单局派生指标；只读原始量，不落库（docs/architecture/data-model.md §4）。 */
export function computeStats(round: Round): RoundStats {
  const hits = round.hits;
  const n = hits.length;
  const clicks = round.clicks;
  const misses = deriveMisses(round);

  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const h of hits) {
    sum += h.rt;
    if (h.rt < min) min = h.rt;
    if (h.rt > max) max = h.rt;
  }

  let rtP90: number | null = null;
  if (n > 0) {
    const sorted = hits.map((h) => h.rt).sort((a, b) => a - b);
    rtP90 = sorted[Math.ceil(0.9 * n) - 1];
  }

  return {
    hits: n,
    clicks,
    empty: clicks - n,
    accuracy: misses === null ? null : clicks + misses === 0 ? 0 : n / (clicks + misses),
    rtAvg: n > 0 ? sum / n : null,
    rtMin: n > 0 ? min : null,
    rtMax: n > 0 ? max : null,
    rtP90,
  };
}

/**
 * 历史汇总。accuracy 按全部命中/(总点击+总到期漏球)计算；
 * 有旧局的到期漏球无法还原时返回 null，rtAvg 仍可计算。
 */
export function summarize(rounds: Round[]): {
  count: number;
  accuracy: number | null;
  rtAvg: number | null;
} {
  if (rounds.length === 0) return { count: 0, accuracy: null, rtAvg: null };

  let attempts = 0;
  let unknownMisses = false;
  let hits = 0;
  let rtSum = 0;
  for (const r of rounds) {
    const misses = deriveMisses(r);
    if (misses === null) unknownMisses = true;
    else attempts += r.clicks + misses;
    for (const h of r.hits) {
      hits += 1;
      rtSum += h.rt;
    }
  }

  return {
    count: rounds.length,
    accuracy: unknownMisses ? null : attempts === 0 ? 0 : hits / attempts,
    rtAvg: hits === 0 ? null : rtSum / hits,
  };
}
