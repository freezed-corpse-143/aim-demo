import type { Round, RoundStats } from "./types";

/** 单局派生指标；只读原始量，不落库（docs/architecture/data-model.md §4）。 */
export function computeStats(round: Round): RoundStats {
  const hits = round.hits;
  const n = hits.length;
  const clicks = round.clicks;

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
    accuracy: clicks === 0 ? 0 : n / clicks,
    rtAvg: n > 0 ? sum / n : null,
    rtMin: n > 0 ? min : null,
    rtMax: n > 0 ? max : null,
    rtP90,
  };
}

/**
 * 历史汇总。accuracy 按总命中/总点击合并计算（不受各局长短构成影响），
 * rtAvg 按全部命中合并求均值；无数据时为 null。
 */
export function summarize(rounds: Round[]): {
  count: number;
  accuracy: number | null;
  rtAvg: number | null;
} {
  if (rounds.length === 0) return { count: 0, accuracy: null, rtAvg: null };

  let clicks = 0;
  let hits = 0;
  let rtSum = 0;
  for (const r of rounds) {
    clicks += r.clicks;
    for (const h of r.hits) {
      hits += 1;
      rtSum += h.rt;
    }
  }

  return {
    count: rounds.length,
    accuracy: clicks === 0 ? 0 : hits / clicks,
    rtAvg: hits === 0 ? null : rtSum / hits,
  };
}
