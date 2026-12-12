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
