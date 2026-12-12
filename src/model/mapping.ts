import type { Calibration, InputMapping } from "./types";

const DEG_TO_RAD = Math.PI / 180;

/** 360° 所需的物理鼠标位移（cm），docs/architecture/runtime-model.md §2。 */
export function cmPer360(i: {
  dpi: number;
  sensitivity: number;
  yawPerCountDeg: number;
}): number {
  const counts360 = 360 / (i.sensitivity * i.yawPerCountDeg);
  return (counts360 / i.dpi) * 2.54;
}

/** 每 count 的理论屏幕位移（CSS px）：focal × tan(每 count 角度)。 */
export function pxPerCount(m: InputMapping, viewportH: number): number {
  const focalPx = viewportH / 2 / Math.tan((m.fovYDeg * DEG_TO_RAD) / 2);
  return focalPx * Math.tan(m.sensitivity * m.yawPerCountDeg * DEG_TO_RAD);
}

/** 有实测校准时返回其 pxPer360，否则 null（浏览器里唯一实测可比量）。 */
export function applyCalibration(c: Calibration | null): number | null {
  return c ? c.pxPer360 : null;
}
