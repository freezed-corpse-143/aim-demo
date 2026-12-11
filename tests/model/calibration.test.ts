import { describe, expect, it } from "vitest";
import { computeCalibration } from "../../src/model/calibration";

describe("computeCalibration", () => {
  it("pxPer360 为样本均值，spreadPct = 标准差/均值×100", () => {
    const c = computeCalibration([15200, 15400, 15600]);
    expect(c.pxPer360).toBe(15400);
    expect(c.quality.samples).toBe(3);
    // 总体标准差 163.299... / 15400 × 100 ≈ 1.0604
    expect(c.quality.spreadPct).toBeCloseTo(1.0604, 3);
    expect(c.method).toBe("swipe360");
    expect(c.schemaVersion).toBe(1);
  });

  it("单样本 spread 为 0", () => {
    const c = computeCalibration([15000]);
    expect(c.pxPer360).toBe(15000);
    expect(c.quality.samples).toBe(1);
    expect(c.quality.spreadPct).toBe(0);
  });

  it("未声明 DPI 时估算值为 null", () => {
    const c = computeCalibration([15000, 15500]);
    expect(c.dpiDeclared).toBeNull();
    expect(c.pxPerCountEstimate).toBeNull();
    expect(c.cmPer360Estimate).toBeNull();
  });

  it("声明 DPI 时给出估算值（1:1 px/count 假设）", () => {
    const c = computeCalibration([15400, 15400], { dpiDeclared: 800, method: "manual" });
    expect(c.method).toBe("manual");
    expect(c.dpiDeclared).toBe(800);
    // 1:1 假设：counts360 = 15400 -> px/count = 1，cm = 15400/800×2.54
    expect(c.pxPerCountEstimate).toBe(1);
    expect(c.cmPer360Estimate).toBeCloseTo((15400 / 800) * 2.54, 10);
  });

  it("空样本不产生 NaN，估算值为 null", () => {
    const c = computeCalibration([], { dpiDeclared: 800 });
    expect(c.pxPer360).toBe(0);
    expect(c.quality.samples).toBe(0);
    expect(c.quality.spreadPct).toBe(0);
    expect(c.pxPerCountEstimate).toBeNull();
    expect(c.cmPer360Estimate).toBeNull();
  });

  it("measuredAt 为可解析的 ISO 时间", () => {
    const c = computeCalibration([15000]);
    expect(Number.isFinite(Date.parse(c.measuredAt))).toBe(true);
  });
});
