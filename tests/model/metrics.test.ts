import { describe, expect, it } from "vitest";
import { computeStats, summarize } from "../../src/model/metrics";
import type { Round, SpawnerConfig } from "../../src/model/types";
import { defaultTarget } from "../../src/store/migrations";

const spawner: SpawnerConfig = {
  schemaVersion: 1,
  id: "sp_default",
  name: "默认",
  timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
  lifetime: { ms: null, countsAsMiss: false },
  placement: {
    strategy: "uniform",
    region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
    minDistancePx: 120,
  },
  size: { radiusPx: 16 },
  targetPick: "weighted",
  targets: [defaultTarget()],
  seed: 20731,
};

function makeRound(over: Partial<Round> = {}): Round {
  const startedAt = "2026-12-11T20:31:00.000Z";
  return {
    id: `${Date.parse(startedAt)}-1a2b`,
    schemaVersion: 1,
    mode: "balls",
    startedAt,
    durationMs: 60034,
    params: {
      durationSec: 60,
      radiusPx: 16,
      areaW: 0.6,
      areaH: 0.6,
      refreshDelayMs: 0,
      preset: "standard",
    },
    canvas: { w: 1440, h: 900, dpr: 1 },
    input: { sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07 },
    calibration: null,
    seed: 20731,
    crosshairId: "ch_standard_cyan",
    spawner,
    hitSoundPackId: "hs_click",
    hitFxId: "fx_standard",
    logId: null,
    clicks: 0,
    hits: [],
    ...over,
  };
}

describe("computeStats", () => {
  it("0 点击 0 命中：accuracy 为 0，反应时间全为 null", () => {
    const s = computeStats(makeRound({ clicks: 0, hits: [] }));
    expect(s).toEqual({
      hits: 0,
      clicks: 0,
      empty: 0,
      accuracy: 0,
      rtAvg: null,
      rtMin: null,
      rtMax: null,
      rtP90: null,
    });
  });

  it("有点击 0 命中：accuracy 为 0，empty = clicks", () => {
    const s = computeStats(makeRound({ clicks: 5, hits: [] }));
    expect(s.accuracy).toBe(0);
    expect(s.empty).toBe(5);
    expect(s.rtAvg).toBeNull();
    expect(s.rtP90).toBeNull();
  });

  it("到期漏球进入分母，且空枪仍只由点击计算", () => {
    const s = computeStats(makeRound({
      clicks: 2,
      misses: 2,
      hits: [{ x: 0.5, y: 0.5, rt: 200 }],
    }));
    expect(s.accuracy).toBe(0.25);
    expect(s.empty).toBe(1);
  });

  it("旧局可能有到期漏球但未记录数量时不伪造准确率", () => {
    const old = makeRound({
      spawner: { ...spawner, targets: [{ ...defaultTarget(), lifetimeMs: 100, countsAsMiss: true }] },
      clicks: 2,
      hits: [{ x: 0.5, y: 0.5, rt: 200 }],
    });
    expect(computeStats(old).accuracy).toBeNull();
    expect(summarize([old]).accuracy).toBeNull();
  });

  it("interval/music 旧局缺 misses 时不伪造准确率", () => {
    for (const mode of ["interval", "music"] as const) {
      const old = makeRound({
        spawner: { ...spawner, timing: { ...spawner.timing, mode } },
        clicks: 4,
        hits: [{ x: 0.5, y: 0.5, rt: 200 }],
      });
      expect(computeStats(old).accuracy).toBeNull();
      expect(summarize([old]).accuracy).toBeNull();
    }
  });

  it("afterHit 旧局缺 misses 且无到期漏球靶时可补 0", () => {
    const old = makeRound({ clicks: 4, hits: [{ x: 0.5, y: 0.5, rt: 200 }] });
    expect(computeStats(old).accuracy).toBe(0.25);
    expect(summarize([old]).accuracy).toBe(0.25);
  });

  it("常规统计：accuracy、avg/min/max、empty", () => {
    const s = computeStats(
      makeRound({
        clicks: 4,
        hits: [
          { x: 0.1, y: 0.1, rt: 200 },
          { x: 0.9, y: 0.9, rt: 400 },
        ],
      }),
    );
    expect(s.hits).toBe(2);
    expect(s.empty).toBe(2);
    expect(s.accuracy).toBe(0.5);
    expect(s.rtAvg).toBe(300);
    expect(s.rtMin).toBe(200);
    expect(s.rtMax).toBe(400);
  });

  it("P90 使用 ceil(0.9n)-1 索引", () => {
    const rts = [700, 100, 1000, 200, 900, 300, 800, 400, 600, 500];
    const s = computeStats(
      makeRound({ clicks: 10, hits: rts.map((rt) => ({ x: 0.5, y: 0.5, rt })) }),
    );
    // n = 10 -> ceil(9) - 1 = 8 -> 排序后第 9 个 = 900
    expect(s.rtP90).toBe(900);
  });

  it("P90 在小样本边界正确（n=1 -> 索引 0）", () => {
    const s = computeStats(makeRound({ clicks: 1, hits: [{ x: 0.5, y: 0.5, rt: 123 }] }));
    expect(s.rtP90).toBe(123);
  });
});

describe("summarize", () => {
  it("跨局准确率合计点击和到期漏球", () => {
    const a = makeRound({ clicks: 2, misses: 1, hits: [{ x: 0.5, y: 0.5, rt: 100 }] });
    const b = makeRound({ clicks: 1, misses: 0, hits: [{ x: 0.5, y: 0.5, rt: 200 }] });
    expect(summarize([a, b]).accuracy).toBe(0.5);
  });

  it("空数组返回 count 0 与 null", () => {
    expect(summarize([])).toEqual({ count: 0, accuracy: null, rtAvg: null });
  });

  it("按总点击/总命中合并准确率，按全部命中求平均反应", () => {
    const a = makeRound({
      clicks: 10,
      hits: [
        { x: 0.5, y: 0.5, rt: 100 },
        { x: 0.5, y: 0.5, rt: 300 },
      ],
    });
    const b = makeRound({
      clicks: 5,
      hits: [
        { x: 0.5, y: 0.5, rt: 200 },
        { x: 0.5, y: 0.5, rt: 400 },
        { x: 0.5, y: 0.5, rt: 600 },
      ],
    });
    const s = summarize([a, b]);
    expect(s.count).toBe(2);
    expect(s.accuracy).toBeCloseTo(5 / 15, 10);
    expect(s.rtAvg).toBeCloseTo(1600 / 5, 10);
  });

  it("有局但全部 0 点击：accuracy 为 0，rtAvg 为 null", () => {
    const s = summarize([makeRound({ clicks: 0, hits: [] })]);
    expect(s).toEqual({ count: 1, accuracy: 0, rtAvg: null });
  });
});
