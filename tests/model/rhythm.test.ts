import { describe, expect, it } from "vitest";
import { beatStats } from "../../src/model/rhythm";
import { spawnerFromParams } from "../../src/app/round";
import type { Round } from "../../src/model/types";

const params = { durationSec: 30, radiusPx: 20, areaW: 0.6, areaH: 0.6, refreshDelayMs: 0, preset: "standard" } as const;
const base: Round = {
  id: "1700000000000-0000", schemaVersion: 1, mode: "balls",
  startedAt: "2023-11-14T22:13:20.000Z", durationMs: 30000,
  params,
  spawner: spawnerFromParams(params, 1),
  canvas: { w: 1440, h: 900, dpr: 1 },
  input: { sensitivity: 1, dpi: 800, yawPerCountDeg: 0.07 },
  calibration: null, seed: 1, crosshairId: "c", hitSoundPackId: "h", hitFxId: "f", logId: null,
  clicks: 4, misses: 2, hits: [],
};

const rhythm = { trackId: "a".repeat(64), displayName: "鼓点.wav", analyzerVersion: "stft-1" };

describe("合拍统计", () => {
  it("普通局与旧局没有节奏快照，显示 —", () => {
    expect(beatStats(base)).toBeNull();
    expect(beatStats({ ...base, rhythm: null })).toBeNull();
  });

  it("按 ±windowMs 计合拍，分母是出靶数而不是点击数", () => {
    const round: Round = { ...base, rhythm: { ...rhythm, targetsShown: 6, windowMs: 80 }, hits: [
      { x: 0.5, y: 0.5, rt: 100, beatOffsetMs: 0 },
      { x: 0.5, y: 0.5, rt: 100, beatOffsetMs: -80 },
      { x: 0.5, y: 0.5, rt: 100, beatOffsetMs: 81 },
      { x: 0.5, y: 0.5, rt: 100, beatOffsetMs: -400 },
    ] };
    const stats = beatStats(round)!;
    expect(stats.onBeat).toBe(2);
    expect(stats.shown).toBe(6);
    expect(stats.ratio).toBeCloseTo(2 / 6);
    expect(stats.biasMedianMs).toBe(-40);
    expect(stats.absP90Ms).toBe(400);
  });

  it("有靶零命中记 0%，零出靶才记 —", () => {
    expect(beatStats({ ...base, rhythm: { ...rhythm, targetsShown: 3, windowMs: 80 } })!.ratio).toBe(0);
    const empty = beatStats({ ...base, rhythm: { ...rhythm, targetsShown: 0, windowMs: 80 } })!;
    expect(empty.ratio).toBeNull();
    expect(empty.onBeat).toBe(0);
    expect(empty.biasMedianMs).toBeNull();
  });
});
