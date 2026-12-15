import { describe, expect, it } from "vitest";
import { currentRadiusPx, pickSpawnPosition, pickTargetSpec } from "../../src/app/spawn";
import { mulberry32 } from "../../src/model/prng";
import type { SpawnerConfig, TargetSizeCurve, TargetSpec, TargetView } from "../../src/model/types";

function spec(id: string, over: Partial<TargetSpec> = {}): TargetSpec {
  return {
    id,
    name: id,
    weight: 1,
    radiusPx: 20,
    lifetimeMs: null,
    countsAsMiss: false,
    armedMs: 0,
    motion: { kind: "static" },
    hitsRequired: 1,
    scoreWeight: 1,
    visualId: null,
    spawnFxId: null,
    hitFxId: null,
    hitSoundPackId: null,
    ...over,
  };
}

function spawner(over: Partial<SpawnerConfig> = {}): SpawnerConfig {
  return {
    schemaVersion: 1,
    id: "s1",
    name: "S1",
    timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
    lifetime: { ms: null, countsAsMiss: false },
    placement: {
      strategy: "uniform",
      region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
      minDistancePx: 0,
    },
    size: { radiusPx: 20 },
    targetPick: "weighted",
    targets: [spec("a")],
    seed: 1,
    ...over,
  };
}

/** 按固定序列返回；序列用尽后重复最后一项，便于断言调用次数。 */
function sequenceRng(values: number[]): { rng: () => number; calls: () => number } {
  let i = 0;
  return {
    rng: () => values[Math.min(i++, values.length - 1)],
    calls: () => i,
  };
}

function view(x: number, y: number, radiusPx = 20): TargetView {
  return { id: "v1", specId: "a", x, y, radiusPx, bornAtMs: 0, hits: 0 };
}

describe("pickTargetSpec", () => {
  it("weighted 按固定 rng 序列落到对应权重区间", () => {
    const cfg = spawner({ targets: [spec("a", { weight: 1 }), spec("b", { weight: 3 })] });
    const rolls = [0, 0.24, 0.25, 0.5, 0.99];
    let i = 0;
    const rng = () => rolls[i++];
    const ids = rolls.map(() => pickTargetSpec(cfg, rng).id);
    expect(ids).toEqual(["a", "a", "b", "b", "b"]);
  });

  it("weighted 长期分布接近权重比例", () => {
    const cfg = spawner({ targets: [spec("a", { weight: 1 }), spec("b", { weight: 3 })] });
    const rng = mulberry32(42);
    const counts: Record<string, number> = { a: 0, b: 0 };
    const draws = 4000;
    for (let i = 0; i < draws; i++) counts[pickTargetSpec(cfg, rng).id]++;
    expect(counts.a / draws).toBeGreaterThan(0.21);
    expect(counts.a / draws).toBeLessThan(0.29);
  });

  it("cycle 按数组顺序循环且与 rng 无关", () => {
    const cfg = spawner({
      targetPick: "cycle",
      targets: [spec("a"), spec("b"), spec("c")],
    });
    const ids = Array.from({ length: 7 }, () => pickTargetSpec(cfg, () => 0).id);
    expect(ids).toEqual(["a", "b", "c", "a", "b", "c", "a"]);
  });
});

describe("pickSpawnPosition", () => {
  const canvas = { w: 1000, h: 500 };

  it("落在归一化 region 换算出的区域内", () => {
    const cfg = spawner();
    const lo = pickSpawnPosition(cfg, () => 0, canvas, []);
    const hi = pickSpawnPosition(cfg, () => 0.999999, canvas, []);
    expect(lo.x).toBeGreaterThanOrEqual(250);
    expect(lo.y).toBeGreaterThanOrEqual(125);
    expect(hi.x).toBeLessThanOrEqual(750);
    expect(hi.y).toBeLessThanOrEqual(375);
  });

  it("与存活目标距离不足时重试，满足 minDistancePx 后返回", () => {
    const cfg = spawner({
      placement: {
        strategy: "uniform",
        region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
        minDistancePx: 10,
      },
    });
    const { rng, calls } = sequenceRng([0, 0, 0.5, 0.5]);
    const pos = pickSpawnPosition(cfg, rng, canvas, [view(250, 125)]);
    expect(pos).toEqual({ x: 500, y: 250 });
    expect(calls()).toBe(4);
  });

  it("32 次仍不满足时放宽，但位置仍合法", () => {
    const cfg = spawner({
      placement: {
        strategy: "uniform",
        region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 },
        minDistancePx: 100,
      },
    });
    const { rng, calls } = sequenceRng([0.5, 0.5]);
    const pos = pickSpawnPosition(cfg, rng, canvas, [view(500, 250)]);
    expect(pos).toEqual({ x: 500, y: 250 });
    // 32 次尝试 × 每次 2 个 rng（x、y），用尽后返回最后一次采样。
    expect(calls()).toBe(64);
    expect(pos.x).toBeGreaterThanOrEqual(250);
    expect(pos.x).toBeLessThanOrEqual(750);
  });

  const region = { cx: 0.5, cy: 0.5, w: 0.5, h: 0.5 };
  const placement = (over: Partial<SpawnerConfig["placement"]>) => spawner({
    placement: { strategy: "circle", region, minDistancePx: 0, ...over },
  });
  const inRegion = (p: { x: number; y: number }) =>
    p.x >= 250 && p.x <= 750 && p.y >= 125 && p.y <= 375;

  it("circle 在中心圆内均匀采样并落在生成区域/画布内", () => {
    const cfg = placement({ strategy: "circle", circleRadiusPx: 60 });
    const rng = mulberry32(9);
    for (let i = 0; i < 200; i++) {
      const p = pickSpawnPosition(cfg, rng, canvas, []);
      expect(inRegion(p)).toBe(true);
      expect(Math.hypot(p.x - 500, p.y - 250)).toBeLessThanOrEqual(60 + 1e-9);
    }
    expect(pickSpawnPosition(cfg, sequenceRng([0, 1]).rng, canvas, [])).toEqual({ x: 560, y: 250 });
  });

  it("circle 有效半径夹到区域半宽/半高，区域超出画布也限制在画布内", () => {
    const clamped = placement({ strategy: "circle", circleRadiusPx: 1000 });
    const p = pickSpawnPosition(clamped, sequenceRng([0, 1]).rng, canvas, []);
    // h=0.5, canvas.h=500 => 半高 125，比半宽 250 小。
    expect(p).toEqual({ x: 625, y: 250 });
    const wide = spawner({
      placement: {
        strategy: "circle",
        region: { cx: 0.95, cy: 0.5, w: 0.5, h: 0.5 },
        minDistancePx: 0,
        circleRadiusPx: 10000,
      },
    });
    const rng = mulberry32(4);
    for (let i = 0; i < 50; i++) {
      const q = pickSpawnPosition(wide, rng, canvas, []);
      expect(q.x).toBeGreaterThanOrEqual(500);
      expect(q.x).toBeLessThanOrEqual(1000);
      expect(q.y).toBeGreaterThanOrEqual(125);
      expect(q.y).toBeLessThanOrEqual(375);
    }
  });

  it("x 约束直接采样可行区间，首靶不限、阈值 0 固定、越界回落", () => {
    const cfg = placement({ strategy: "x", maxDeltaXPx: 50 });
    const prev = { x: 500, y: 250 };
    const rng = mulberry32(12);
    for (let i = 0; i < 100; i++) {
      const p = pickSpawnPosition(cfg, rng, canvas, [], prev);
      expect(Math.abs(p.x - prev.x)).toBeLessThanOrEqual(50 + 1e-9);
      expect(inRegion(p)).toBe(true);
    }
    const first = pickSpawnPosition(cfg, sequenceRng([0, 0]).rng, canvas, [], null);
    expect(first).toEqual({ x: 250, y: 125 });
    const zero = placement({ strategy: "x", maxDeltaXPx: 0 });
    expect(pickSpawnPosition(zero, sequenceRng([0.99, 0.5]).rng, canvas, [], { x: 400, y: 250 }))
      .toEqual({ x: 400, y: 250 });
    // 上一靶在区域外：阈值 20 仍存在可行区间 [250, 260]。
    const near = placement({ strategy: "x", maxDeltaXPx: 20 });
    const feasible = pickSpawnPosition(near, sequenceRng([0.5, 0.5]).rng, canvas, [], { x: 240, y: 250 });
    expect(feasible.x).toBeGreaterThanOrEqual(250);
    expect(feasible.x).toBeLessThanOrEqual(260);
    expect(Math.abs(feasible.x - 240)).toBeLessThanOrEqual(20);
    // 上一靶与区域无交集时取区域内最近点。
    expect(pickSpawnPosition(near, sequenceRng([0.5, 0.5]).rng, canvas, [], { x: 0, y: 250 }).x)
      .toBe(250);
  });

  it("y 约束与 x 对称：可行区间、首靶不限、阈值 0 固定", () => {
    const cfg = placement({ strategy: "y", maxDeltaYPx: 30 });
    const prev = { x: 300, y: 250 };
    const rng = mulberry32(21);
    for (let i = 0; i < 100; i++) {
      const p = pickSpawnPosition(cfg, rng, canvas, [], prev);
      expect(Math.abs(p.y - prev.y)).toBeLessThanOrEqual(30 + 1e-9);
      expect(inRegion(p)).toBe(true);
    }
    expect(pickSpawnPosition(cfg, sequenceRng([0, 0]).rng, canvas, [], null)).toEqual({ x: 250, y: 125 });
    const zero = placement({ strategy: "y", maxDeltaYPx: 0 });
    expect(pickSpawnPosition(zero, sequenceRng([0.5, 0.99]).rng, canvas, [], prev))
      .toEqual({ x: 500, y: 250 });
    const outside = pickSpawnPosition(cfg, sequenceRng([0.5, 0.5]).rng, canvas, [], { x: 300, y: 390 });
    expect(outside.y).toBeGreaterThanOrEqual(360);
    expect(outside.y).toBeLessThanOrEqual(375);
  });

  it("distance 约束保证阈值内，阈值 0/极小阈值回落到上一靶，首靶不限", () => {
    const cfg = placement({ strategy: "distance", maxDistancePx: 80 });
    const prev = { x: 500, y: 250 };
    const rng = mulberry32(33);
    for (let i = 0; i < 100; i++) {
      const p = pickSpawnPosition(cfg, rng, canvas, [], prev);
      expect(Math.hypot(p.x - prev.x, p.y - prev.y)).toBeLessThanOrEqual(80 + 1e-9);
      expect(inRegion(p)).toBe(true);
    }
    expect(pickSpawnPosition(cfg, sequenceRng([0, 0]).rng, canvas, [], null)).toEqual({ x: 250, y: 125 });
    const tiny = sequenceRng([0, 0]);
    const fallback = pickSpawnPosition(
      placement({ strategy: "distance", maxDistancePx: 0 }),
      tiny.rng,
      canvas,
      [],
      prev,
    );
    expect(fallback).toEqual(prev);
    expect(tiny.calls()).toBe(64);
    // 上一靶在区域外：取矩形内最近点，距离 10 ≤ 阈值 20。
    const near = pickSpawnPosition(
      placement({ strategy: "distance", maxDistancePx: 20 }),
      sequenceRng([0, 0]).rng,
      canvas,
      [],
      { x: 240, y: 250 },
    );
    expect(near).toEqual({ x: 250, y: 250 });
    expect(Math.hypot(near.x - 240, near.y - 250)).toBeLessThanOrEqual(20);
  });

  it("相同 seed 在新策略下位置序列完全确定", () => {
    const strategies = ["circle", "x", "y", "distance"] as const;
    for (const strategy of strategies) {
      const cfg = placement({
        strategy,
        circleRadiusPx: 70,
        maxDeltaXPx: 40,
        maxDeltaYPx: 40,
        maxDistancePx: 70,
      });
      const run = () => {
        const rng = mulberry32(99);
        let prev: { x: number; y: number } | null = null;
        const out: Array<{ x: number; y: number }> = [];
        for (let i = 0; i < 6; i++) {
          prev = pickSpawnPosition(cfg, rng, canvas, [], prev);
          out.push(prev);
        }
        return out;
      };
      expect(run()).toEqual(run());
    }
  });
});

describe("currentRadiusPx", () => {
  const curve = (over: Partial<TargetSizeCurve> = {}): TargetSizeCurve => ({
    fromPx: 20,
    toPx: 10,
    overMs: 1000,
    easing: "linear",
    ...over,
  });

  it("无 sizeCurve 时恒为 radiusPx", () => {
    expect(currentRadiusPx(spec("a", { radiusPx: 17 }), 12345)).toBe(17);
  });

  it("linear 在 overMs 内插值并在两端截断", () => {
    const s = spec("a", { sizeCurve: curve() });
    expect(currentRadiusPx(s, 0)).toBe(20);
    expect(currentRadiusPx(s, 500)).toBe(15);
    expect(currentRadiusPx(s, 5000)).toBe(10);
    expect(currentRadiusPx(s, -100)).toBe(20);
  });

  it("easeOut 在同样进度下大于线性值", () => {
    const s = spec("a", { sizeCurve: curve({ easing: "easeOut", fromPx: 20, toPx: 12 }) });
    expect(currentRadiusPx(s, 500)).toBeCloseTo(14, 10);
  });
});
