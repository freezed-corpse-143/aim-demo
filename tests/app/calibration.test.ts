import { describe, expect, it } from "vitest";
import {
  CALIBRATION_SAMPLES,
  CALIBRATION_SPREAD_WARN_PCT,
  MIN_SWIPE_PX,
  createCalibrationRun,
} from "../../src/app/calibration";

const now = (): string => "2026-12-12T09:00:00.000Z";

function swipe(run: ReturnType<typeof createCalibrationRun>, px: number): number | null {
  run.begin();
  run.addDelta(px / 2);
  run.addDelta(px / 2);
  return run.endSwipe();
}

describe("360° 校准运行态", () => {
  it("三次划动取均值并生成可保存的校准", () => {
    const run = createCalibrationRun({ dpiDeclared: 800, now });
    expect(swipe(run, 9000)).toBe(9000);
    expect(swipe(run, 9100)).toBe(9100);
    expect(swipe(run, 8900)).toBe(8900);

    const cal = run.complete();
    expect(cal).not.toBeNull();
    expect(cal?.pxPer360).toBeCloseTo(9000, 6);
    expect(cal?.dpiDeclared).toBe(800);
    expect(cal?.pxPerCountEstimate).toBeCloseTo(1, 6); // 浏览器只给 CSS px，1:1 估算
    expect(cal?.cmPer360Estimate).toBeCloseTo((9000 / 800) * 2.54, 4);
    expect(cal?.quality.samples).toBe(3);
    expect(cal?.quality.spreadPct).toBeGreaterThan(0);
    expect(cal?.measuredAt).toBe(now());
    expect(run.needsRetry()).toBe(false);
  });

  it("未开始采集时 addDelta / endSwipe 无效", () => {
    const run = createCalibrationRun();
    run.addDelta(5000);
    expect(run.endSwipe()).toBeNull();
    expect(run.samples()).toEqual([]);
    expect(run.complete()).toBeNull();
    expect(run.spreadPct()).toBeNull();
  });

  it("小于最小位移的划动作废", () => {
    const run = createCalibrationRun();
    run.begin();
    run.addDelta(MIN_SWIPE_PX - 1);
    expect(run.endSwipe()).toBeNull();
    expect(run.samples()).toEqual([]);
  });

  it("反向划动取绝对值", () => {
    const run = createCalibrationRun();
    run.begin();
    run.addDelta(-4000);
    expect(run.endSwipe()).toBe(4000);
  });

  it("偏差超过阈值时提示重测", () => {
    const run = createCalibrationRun();
    swipe(run, 1000);
    swipe(run, 3000);
    swipe(run, 1000);
    const spread = run.spreadPct();
    expect(spread).not.toBeNull();
    expect(spread!).toBeGreaterThan(CALIBRATION_SPREAD_WARN_PCT);
    expect(run.needsRetry()).toBe(true);
  });

  it("满 3 次后不能再开始；reset 可重来", () => {
    const run = createCalibrationRun();
    for (let i = 0; i < CALIBRATION_SAMPLES; i++) swipe(run, 5000);
    expect(run.samples()).toHaveLength(CALIBRATION_SAMPLES);

    run.begin();
    expect(run.isCapturing()).toBe(false);

    run.reset();
    expect(run.samples()).toEqual([]);
    expect(run.complete()).toBeNull();
    expect(run.isCapturing()).toBe(false);
  });
});
