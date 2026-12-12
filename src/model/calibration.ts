import type { Calibration } from "./types";

/**
 * 由 360° 横划样本汇总校准值（docs/architecture/runtime-model.md §2）。
 * pxPer360 = 样本均值；spreadPct = 总体标准差 / 均值 × 100。
 *
 * pxPerCountEstimate / cmPer360Estimate 仅在声明 DPI 时给出。
 * 浏览器只暴露 movementX（CSS px），无法拿到原始 counts，故按 1:1 假设
 * （1 CSS px ≈ 1 count）估算；接入 raw input 后可替换该换算。
 */
export function computeCalibration(
  samples: number[],
  opts: { method?: "swipe360" | "manual"; dpiDeclared?: number | null } = {},
): Calibration {
  const n = samples.length;
  const mean = n === 0 ? 0 : samples.reduce((a, b) => a + b, 0) / n;

  let spreadPct = 0;
  if (n > 0 && mean > 0) {
    const variance = samples.reduce((a, s) => a + (s - mean) ** 2, 0) / n;
    spreadPct = (Math.sqrt(variance) / mean) * 100;
  }

  const dpi = opts.dpiDeclared ?? null;
  const haveDpi = typeof dpi === "number" && dpi > 0;
  // 1:1 假设下 counts360 = pxPer360
  const counts360 = mean;
  const estimable = haveDpi && mean > 0;

  return {
    schemaVersion: 1,
    method: opts.method ?? "swipe360",
    pxPer360: mean,
    dpiDeclared: haveDpi ? dpi : null,
    pxPerCountEstimate: estimable ? mean / counts360 : null,
    cmPer360Estimate: estimable ? (counts360 / dpi) * 2.54 : null,
    measuredAt: new Date().toISOString(),
    quality: { samples: n, spreadPct },
  };
}
