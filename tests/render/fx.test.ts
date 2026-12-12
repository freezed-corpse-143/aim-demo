import { describe, expect, it } from "vitest";
import { BASE_RADIUS_PX, DEFAULT_HIT_FX, drawImpacts, impactProgress } from "../../src/render/fx";
import type { FxContext } from "../../src/render/fx";
import type { Impact } from "../../src/model/types";

interface Call {
  op: string;
  args: unknown[];
}

function fakeCtx(): { ctx: FxContext; calls: Call[] } {
  const calls: Call[] = [];
  const record =
    (op: string) =>
    (...args: unknown[]): void => {
      calls.push({ op, args });
    };
  const ctx: FxContext = {
    globalAlpha: 1,
    strokeStyle: "",
    lineWidth: 1,
    beginPath: record("beginPath"),
    arc: record("arc"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    stroke: record("stroke"),
  };
  return { ctx, calls };
}

const ops = (calls: Call[], op: string): unknown[][] =>
  calls.filter((c) => c.op === op).map((c) => c.args);

const impact = (over: Partial<Impact> = {}): Impact => ({ x: 100, y: 200, tMs: 0, targetId: "t1", ...over });

describe("impactProgress", () => {
  it("边界返回 0 / 1", () => {
    expect(impactProgress(0, 180, "easeOut")).toBe(0);
    expect(impactProgress(-10, 180, "easeOut")).toBe(0);
    expect(impactProgress(180, 180, "easeOut")).toBe(1);
    expect(impactProgress(999, 180, "easeOut")).toBe(1);
  });

  it("未到时长时随 age 单调递增且不越界", () => {
    const samples = [1, 20, 60, 90, 120, 179].map((age) => impactProgress(age, 180, "easeOut"));
    for (let i = 1; i < samples.length; i += 1) expect(samples[i]).toBeGreaterThan(samples[i - 1]);
    for (const v of samples) {
      expect(v).toBeGreaterThan(0);
      expect(v).toBeLessThan(1);
    }
    expect(impactProgress(90, 180, "linear")).toBeCloseTo(0.5, 10);
    expect(impactProgress(90, 180, "easeOut")).toBeCloseTo(1 - 0.5 ** 3, 10);
  });
});

describe("drawImpacts", () => {
  it("age 0 画一次 ring 与两条 marker 线", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact()], 0, { fx: DEFAULT_HIT_FX });
    expect(ops(calls, "arc")).toHaveLength(1);
    expect(ops(calls, "arc")[0][2]).toBeCloseTo(BASE_RADIUS_PX * 0.4, 10);
    expect(ops(calls, "moveTo")).toHaveLength(2);
    expect(ops(calls, "lineTo")).toHaveLength(2);
  });

  it("ring 在 marker 之前绘制", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact()], 0, { fx: DEFAULT_HIT_FX });
    const ring = calls.findIndex((c) => c.op === "arc");
    const marker = calls.findIndex((c) => c.op === "moveTo");
    expect(ring).toBeGreaterThanOrEqual(0);
    expect(ring).toBeLessThan(marker);
  });

  it("age 超过 320ms 不绘制", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact()], 321, { fx: DEFAULT_HIT_FX });
    expect(calls).toEqual([]);
  });

  it("age 320ms 时 ring 已到终点、marker 已结束", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact()], 320, { fx: DEFAULT_HIT_FX });
    expect(ops(calls, "arc")[0][2]).toBeCloseTo(BASE_RADIUS_PX * 2.4, 10);
    expect(ops(calls, "moveTo")).toHaveLength(0);
  });

  it("未来命中（age<0）跳过", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact({ tMs: 500 })], 0, { fx: DEFAULT_HIT_FX });
    expect(calls).toEqual([]);
  });

  it("只处理最后 8 个命中", () => {
    const { ctx, calls } = fakeCtx();
    const impacts = Array.from({ length: 12 }, (_, i) => impact({ x: i * 10 }));
    drawImpacts(ctx, impacts, 0, { fx: DEFAULT_HIT_FX });
    expect(ops(calls, "arc")).toHaveLength(8);
    expect(ops(calls, "arc")[0][0]).toBe(40);
  });

  it("reducedMotion 不画 ring，只保留静态 marker", () => {
    const { ctx, calls } = fakeCtx();
    drawImpacts(ctx, [impact()], 50, { fx: DEFAULT_HIT_FX, reducedMotion: true });
    expect(ops(calls, "arc")).toHaveLength(0);
    expect(ops(calls, "moveTo")).toHaveLength(2);
    drawImpacts(ctx, [impact()], 121, { fx: DEFAULT_HIT_FX, reducedMotion: true });
    expect(ops(calls, "arc")).toHaveLength(0);
    expect(ops(calls, "moveTo")).toHaveLength(2);
  });
});
