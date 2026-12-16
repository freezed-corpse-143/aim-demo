import { describe, expect, it } from "vitest";
import { createLogRecorder, snapshotLogSettings } from "../../src/app/log";
import { computeBehavior } from "../../src/model/behavior";
import { spawnerFromParams } from "../../src/app/round";
import type { RoundLogV1 } from "../../src/model/types";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

const W = 800;
const H = 600;

function logOf(
  points: Array<{ t: number; x: number; y: number }>,
  target?: { x: number; y: number },
) {
  const training = defaultTraining();
  const spawner = spawnerFromParams(training, 1);
  const recorder = createLogRecorder(60, {
    runId: "run-behavior",
    canvas: { width: W, height: H, dpr: 1 },
    seed: 1,
    config: {
      settings: snapshotLogSettings(defaultSettings()),
      training,
      spawner,
      durationMs: 1000,
      countdownMs: 0,
    },
    specs: spawner.targets,
  });
  if (target) recorder.spawnTarget({ targetId: 1, specId: 0, tMs: 0, x: target.x / W, y: target.y / H, radiusPx: 20 });
  for (const p of points) recorder.sample(p.t, p.x / W, p.y / H);
  if (target) recorder.endTarget(1, 1000, 4);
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

  it("有目标时按画布 CSS px 统计平均距靶", () => {
    const stats = logOf([
      { t: 0, x: 80, y: 60 },
      { t: 16, x: 80, y: 60 },
    ], { x: 0, y: 0 });
    expect(stats?.avgDistanceToTargetPx).toBeCloseTo(100, 5);
  });

  it("样本不足返回 null", () => {
    expect(logOf([{ t: 0, x: 0, y: 0 }])).toBeNull();
  });

  it("V1 量化像素列仍可派生指标", () => {
    const v1: RoundLogV1 = {
      schemaVersion: 1,
      roundId: "v1",
      sampleHz: 60,
      inputHz: 0,
      durationMs: 100,
      columns: {
        t: Int32Array.from([0, 100]),
        px: Int16Array.from([0, 800]),
        py: Int16Array.from([0, 0]),
        tx: Int16Array.from([-1, -1]),
        ty: Int16Array.from([-1, -1]),
        targetId: Uint8Array.from([0, 0]),
        flags: Uint8Array.from([0, 0]),
      },
      events: [],
      dropped: 0,
    };
    const stats = computeBehavior(v1);
    expect(stats?.pathPx).toBeCloseTo(100, 5);
    expect(stats?.avgSpeedPxPerSec).toBeCloseTo(1000, 5);
  });
});

describe("computeBehavior V2 靶点在场游标", () => {
  it("重叠靶取最早在场者，靶间空档不计距靶，终点不含", () => {
    const training = defaultTraining();
    const spawner = spawnerFromParams(training, 1);
    const recorder = createLogRecorder(60, {
      runId: "run-overlap",
      canvas: { width: 800, height: 600, dpr: 1 },
      seed: 1,
      config: {
        settings: snapshotLogSettings(defaultSettings()),
        training,
        spawner,
        durationMs: 300,
        countdownMs: 0,
      },
      specs: spawner.targets,
    });
    // 靶 1: [0,100)，靶 2: [80,180) 重叠，靶 3: [220,300) 与靶 2 间隔 40 ms 空档。
    recorder.spawnTarget({ targetId: 1, specId: 0, tMs: 0, x: 0, y: 0, radiusPx: 20 });
    recorder.spawnTarget({ targetId: 2, specId: 0, tMs: 80, x: 0.25, y: 0, radiusPx: 20 });
    recorder.spawnTarget({ targetId: 3, specId: 0, tMs: 220, x: 0.5, y: 0, radiusPx: 20 });
    recorder.endTarget(1, 100, 2);
    recorder.endTarget(2, 180, 2);
    recorder.endTarget(3, 300, 4);
    for (const t of [0, 50, 80, 100, 150, 180, 200, 220, 250]) {
      recorder.sample(t, 0, 0);
    }
    const log = { ...recorder.finish({ durationMs: 300, inputHz: 0 }), roundId: "overlap" };
    const stats = computeBehavior(log);
    // 步长指标从第二个采样起：50,80→靶1(0px)；100,150→靶2(200px)；220,250→靶3(400px)；180/200 空档跳过。
    expect(stats?.avgDistanceToTargetPx).toBeCloseTo((0 + 0 + 200 + 200 + 400 + 400) / 6, 5);
  });
});
