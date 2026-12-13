import type { BeatStats, Round } from "./types";

/** 合拍容差：暂定 80 ms，随快照记录，便于旧局按当时口径解读。 */
export const ON_BEAT_MS = 80;

function median(sorted: number[]): number | null {
  if (!sorted.length) return null;
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * 合拍率 = 落在 ±windowMs 的命中 ÷ 实际出靶数；空间命中与漏球口径不变。
 * 无节奏快照的旧局返回 null，不补算、不猜曲目。
 */
export function beatStats(round: Round): BeatStats | null {
  const rhythm = round.rhythm;
  if (!rhythm) return null;
  const offsets = round.hits.flatMap((hit) =>
    typeof hit.beatOffsetMs === "number" && Number.isFinite(hit.beatOffsetMs) ? [hit.beatOffsetMs] : []);
  const onBeat = offsets.filter((offset) => Math.abs(offset) <= rhythm.windowMs).length;
  const absolute = offsets.map(Math.abs).sort((a, b) => a - b);
  return {
    windowMs: rhythm.windowMs,
    shown: rhythm.targetsShown,
    onBeat,
    ratio: rhythm.targetsShown ? onBeat / rhythm.targetsShown : null,
    biasMedianMs: median(offsets.slice().sort((a, b) => a - b)),
    absP90Ms: absolute.length ? absolute[Math.ceil(0.9 * absolute.length) - 1] : null,
  };
}
