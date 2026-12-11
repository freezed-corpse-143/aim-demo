import { describe, expect, it } from "vitest";
import { applyCalibration, cmPer360, pxPerCount } from "../../src/model/mapping";
import type { Calibration, InputMapping } from "../../src/model/types";

const mapping: InputMapping = {
  schemaVersion: 1,
  dpi: 800,
  sensitivity: 0.42,
  yawPerCountDeg: 0.07,
  mapping: "camera3d",
  fovYDeg: 90,
  acceleration: { enabled: false, exponent: 1, capMultiplier: 1 },
  filter: { mode: "none", tauMs: 0 },
  clamp: { maxPxPerFrame: 400 },
};

describe("cmPer360", () => {
  it("文档示例：dpi 800 / sens 0.42 / yaw 0.07 ⇒ ≈ 38.88 cm", () => {
    expect(cmPer360({ dpi: 800, sensitivity: 0.42, yawPerCountDeg: 0.07 })).toBeCloseTo(38.88, 1);
  });

  it("DPI 翻倍则每 360° 物理距离减半", () => {
    const a = cmPer360({ dpi: 800, sensitivity: 0.42, yawPerCountDeg: 0.07 });
    const b = cmPer360({ dpi: 1600, sensitivity: 0.42, yawPerCountDeg: 0.07 });
    expect(b).toBeCloseTo(a / 2, 10);
  });
});

describe("pxPerCount", () => {
  it("文档示例：viewportH 900 / fovY 90 ⇒ ≈ 0.231 px", () => {
    expect(pxPerCount(mapping, 900)).toBeCloseTo(0.231, 3);
  });

  it("焦距随视口高度线性缩放", () => {
    const a = pxPerCount(mapping, 900);
    const b = pxPerCount(mapping, 1800);
    expect(b).toBeCloseTo(a * 2, 10);
  });
});

describe("applyCalibration", () => {
  it("未校准返回 null", () => {
    expect(applyCalibration(null)).toBeNull();
  });

  it("已校准返回实测 pxPer360", () => {
    const c: Calibration = {
      schemaVersion: 1,
      method: "swipe360",
      pxPer360: 15400,
      dpiDeclared: 800,
      pxPerCountEstimate: 1,
      cmPer360Estimate: 48.9,
      measuredAt: "2026-12-11T20:05:00.000Z",
      quality: { samples: 3, spreadPct: 1.8 },
    };
    expect(applyCalibration(c)).toBe(15400);
  });
});
