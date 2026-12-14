import type { BehaviorStats, RoundLog } from "./types";

/** 位置量化单位，与 app/log.ts 一致。 */
const QUANT = 8;
/** 低于该速度视为静止，px/s */
const IDLE_SPEED = 50;
/** 方向反转需要的最小速度，px/s */
const REVERSAL_SPEED = 200;

/**
 * 从 SoA 行为日志派生轨迹指标。
 * 只在读取时计算；日志本身不存派生值，改口径不会让历史数据自相矛盾。
 */
export function computeBehavior(log: RoundLog): BehaviorStats | null {
  const n = log.columns.t.length;
  if (n < 2) return null;

  let pathPx = 0;
  let peakSpeed = 0;
  let idleSteps = 0;
  let steps = 0;
  let reversals = 0;
  let sumStepSq = 0;
  let distToTargetSum = 0;
  let distToTargetCount = 0;
  let prevVx: number | null = null;
  let prevVy = 0;
  let prevSpeed = 0;

  for (let i = 1; i < n; i++) {
    const dtMs = log.columns.t[i] - log.columns.t[i - 1];
    if (dtMs <= 0) continue;

    const dx = (log.columns.px[i] - log.columns.px[i - 1]) / QUANT;
    const dy = (log.columns.py[i] - log.columns.py[i - 1]) / QUANT;
    const dist = Math.hypot(dx, dy);
    const speed = (dist / dtMs) * 1000;

    pathPx += dist;
    sumStepSq += dist * dist;
    peakSpeed = Math.max(peakSpeed, speed);
    if (speed < IDLE_SPEED) idleSteps++;
    steps++;

    const vx = dx / dtMs;
    const vy = dy / dtMs;
    // 两端口径：上一步与当前步都必须超过阈值，静止/亚像素抖动不构成反转。
    if (prevVx !== null && prevSpeed > REVERSAL_SPEED
      && prevVx * vx + prevVy * vy < 0 && speed > REVERSAL_SPEED) {
      reversals++;
    }
    prevVx = vx;
    prevVy = vy;
    prevSpeed = speed;

    const tx = log.columns.tx[i];
    const ty = log.columns.ty[i];
    if (tx !== -1 && ty !== -1) {
      distToTargetSum += Math.hypot(log.columns.px[i] - tx, log.columns.py[i] - ty) / QUANT;
      distToTargetCount++;
    }
  }

  if (steps === 0) return null;
  const meanStep = pathPx / steps;
  const variance = Math.max(0, sumStepSq / steps - meanStep * meanStep);
  const elapsedMs = log.columns.t[n - 1] - log.columns.t[0];
  const seconds = elapsedMs > 0 ? elapsedMs / 1000 : 0;

  return {
    samples: n,
    pathPx,
    avgSpeedPxPerSec: seconds > 0 ? pathPx / seconds : 0,
    peakSpeedPxPerSec: peakSpeed,
    idleRatio: idleSteps / steps,
    reversals,
    jitterPx: Math.sqrt(variance),
    avgDistanceToTargetPx: distToTargetCount > 0 ? distToTargetSum / distToTargetCount : null,
  };
}
