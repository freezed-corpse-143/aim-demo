import type { Calibration } from "../model/types";
import { computeCalibration } from "../model/calibration";

/** 需要完成的划动次数。 */
export const CALIBRATION_SAMPLES = 3;
/** 偏差超过该百分比提示重测。 */
export const CALIBRATION_SPREAD_WARN_PCT = 5;
/** 单次划动的最小位移（CSS px），过滤误触与手抖。 */
export const MIN_SWIPE_PX = 200;

export interface CalibrationRunOptions {
  dpiDeclared?: number | null;
  /** 注入时钟，测试用；默认 new Date().toISOString()。 */
  now?: () => string;
}

export interface CalibrationRun {
  /** 开始一次划动；已在采集中时忽略。 */
  begin(): void;
  /** 累计有符号位移；未采集时忽略。 */
  addDelta(dx: number): void;
  /**
   * 结束一次划动并记录 |总位移|。
   * 未采集或位移小于 MIN_SWIPE_PX 时返回 null（本次作废）。
   */
  endSwipe(): number | null;
  isCapturing(): boolean;
  /** 当前这次划动的累计位移（有符号）。 */
  currentPx(): number;
  samples(): readonly number[];
  /** 样本满 3 个时生成校准结果，否则 null。 */
  complete(): Calibration | null;
  /** 偏差百分比；样本不足时 null。 */
  spreadPct(): number | null;
  /** 偏差超过阈值，需要重测。 */
  needsRetry(): boolean;
  reset(): void;
}

/**
 * 360° 校准的运行态：累计 pointer lock 下的 movementX，三次取均值。
 * 只做状态与算术，不懂 DOM 与 React/VNode，便于单测。
 */
export function createCalibrationRun(opts: CalibrationRunOptions = {}): CalibrationRun {
  const now = opts.now ?? (() => new Date().toISOString());
  const samples: number[] = [];
  let capturing = false;
  let current = 0;

  const spreadPct = (): number | null => {
    if (samples.length < CALIBRATION_SAMPLES) return null;
    return computeCalibration(samples, { dpiDeclared: opts.dpiDeclared ?? null }).quality.spreadPct;
  };

  return {
    begin(): void {
      if (capturing || samples.length >= CALIBRATION_SAMPLES) return;
      capturing = true;
      current = 0;
    },
    addDelta(dx: number): void {
      if (!capturing) return;
      current += dx;
    },
    endSwipe(): number | null {
      if (!capturing) return null;
      capturing = false;
      const px = Math.abs(current);
      current = 0;
      if (px < MIN_SWIPE_PX) return null;
      samples.push(px);
      return px;
    },
    isCapturing: () => capturing,
    currentPx: () => current,
    samples: () => samples,
    complete(): Calibration | null {
      if (samples.length < CALIBRATION_SAMPLES) return null;
      const calibration = computeCalibration(samples, { dpiDeclared: opts.dpiDeclared ?? null });
      return { ...calibration, measuredAt: now() };
    },
    spreadPct,
    needsRetry(): boolean {
      const spread = spreadPct();
      return spread !== null && spread > CALIBRATION_SPREAD_WARN_PCT;
    },
    reset(): void {
      samples.length = 0;
      capturing = false;
      current = 0;
    },
  };
}
