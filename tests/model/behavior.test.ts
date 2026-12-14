import { describe, expect, it } from "vitest";
import { createLogRecorder } from "../../src/app/log";
import { computeBehavior } from "../../src/model/behavior";

function logOf(points: Array<{ t: number; x: number; y: number; tx?: number; ty?: number }>) {
  const recorder = createLogRecorder(60);
  for (const p of points) {
    recorder.sample(
      p.t,
      p.x,
      p.y,
      p.tx == null || p.ty == null ? null : { id: 1, x: p.tx, y: p.ty },
    );
  }
  return computeBehavior({ ...recorder.finish({ durationMs: 1000, inputHz: 0 }), roundId: "1-x" });
}

describe("computeBehavior", () => {
  it("直线移动：总长、平均/峰值速度", () => {
    const stats = logOf([
      { t: 0, x: 0, y: 0 },
      { t: 100, x: 100, y: 0 },
    ]);
    expect(stats?.pathPx).toBeCloseTo(100, 5);
    expect(stats?.avgSpeedPxPerSec).toBeCloseTo(1000, 5);
    expect(stats?.peakSpeedPxPerSec).toBeCloseTo(1000, 5);
    expect(stats?.idleRatio).toBe(0);
    expect(stats?.reversals).toBe(0);
    expect(stats?.jitterPx).toBe(0);
    expect(stats?.avgDistanceToTargetPx).toBeNull();
  });

  it("静止：空闲占比为 1", () => {
    const stats = logOf([
      { t: 0, x: 10, y: 10 },
      { t: 16, x: 10, y: 10 },
      { t: 32, x: 10, y: 10 },
    ]);
    expect(stats?.pathPx).toBe(0);
    expect(stats?.idleRatio).toBe(1);
  });

  it("方向反转只计一次", () => {
    const stats = logOf([
      { t: 0, x: 0, y: 0 },
      { t: 100, x: 100, y: 0 },
      { t: 200, x: 0, y: 0 },
    ]);
    expect(stats?.reversals).toBe(1);
    expect(stats?.pathPx).toBeCloseTo(200, 5);
  });

  it("上一步低于反转速度时不计反转", () => {
    const stats = logOf([
      { t: 0, x: 0, y: 10 },
      { t: 100, x: 1, y: 10 },
      { t: 116, x: -5, y: 10 },
    ]);
    expect(stats?.reversals).toBe(0);
  });

  it("静止亚像素抖动后的快速反向不计反转", () => {
    const stats = logOf([
      { t: 0, x: 10, y: 10 },
      { t: 16, x: 10.125, y: 10 },
      { t: 32, x: 0, y: 10 },
    ]);
    expect(stats?.reversals).toBe(0);
  });

  it("有目标时统计平均距靶", () => {
    const stats = logOf([
      { t: 0, x: 80, y: 60, tx: 0, ty: 0 },
      { t: 16, x: 80, y: 60, tx: 0, ty: 0 },
    ]);
    expect(stats?.avgDistanceToTargetPx).toBeCloseTo(100, 5);
  });

  it("样本不足返回 null", () => {
    expect(logOf([{ t: 0, x: 0, y: 0 }])).toBeNull();
  });
});
