import type { BehaviorStats, LogTargetRow, RoundLog, RoundLogV1, RoundLogV2 } from "./types";

/** V1 位置量化单位，与旧 app/log.ts 一致。 */
const QUANT = 8;
/** 低于该速度视为静止，px/s */
const IDLE_SPEED = 50;
/** 方向反转需要的最小速度，px/s */
const REVERSAL_SPEED = 200;

interface Accumulator {
  pathPx: number;
  peakSpeed: number;
  idleSteps: number;
  steps: number;
  reversals: number;
  sumStepSq: number;
  distToTargetSum: number;
  distToTargetCount: number;
  prevVx: number | null;
  prevVy: number;
  prevSpeed: number;
}

function newAccumulator(): Accumulator {
  return {
    pathPx: 0, peakSpeed: 0, idleSteps: 0, steps: 0, reversals: 0, sumStepSq: 0,
    distToTargetSum: 0, distToTargetCount: 0, prevVx: null, prevVy: 0, prevSpeed: 0,
  };
}

function addStep(acc: Accumulator, dx: number, dy: number, dtMs: number): void {
  const dist = Math.hypot(dx, dy);
  const speed = (dist / dtMs) * 1000;
  acc.pathPx += dist;
  acc.sumStepSq += dist * dist;
  acc.peakSpeed = Math.max(acc.peakSpeed, speed);
  if (speed < IDLE_SPEED) acc.idleSteps++;
  acc.steps++;

  const vx = dx / dtMs;
  const vy = dy / dtMs;
  // 两端口径：上一步与当前步都必须超过阈值，静止/亚像素抖动不构成反转。
  if (acc.prevVx !== null && acc.prevSpeed > REVERSAL_SPEED
    && acc.prevVx * vx + acc.prevVy * vy < 0 && speed > REVERSAL_SPEED) {
    acc.reversals++;
  }
  acc.prevVx = vx;
  acc.prevVy = vy;
  acc.prevSpeed = speed;
}

function resultOf(acc: Accumulator, samples: number, elapsedMs: number): BehaviorStats | null {
  if (acc.steps === 0) return null;
  const meanStep = acc.pathPx / acc.steps;
  const variance = Math.max(0, acc.sumStepSq / acc.steps - meanStep * meanStep);
  const seconds = elapsedMs > 0 ? elapsedMs / 1000 : 0;
  return {
    samples,
    pathPx: acc.pathPx,
    avgSpeedPxPerSec: seconds > 0 ? acc.pathPx / seconds : 0,
    peakSpeedPxPerSec: acc.peakSpeed,
    idleRatio: acc.idleSteps / acc.steps,
    reversals: acc.reversals,
    jitterPx: Math.sqrt(variance),
    avgDistanceToTargetPx: acc.distToTargetCount > 0 ? acc.distToTargetSum / acc.distToTargetCount : null,
  };
}

function computeV1(log: RoundLogV1): BehaviorStats | null {
  const n = log.columns.t.length;
  if (n < 2) return null;
  const acc = newAccumulator();
  for (let i = 1; i < n; i++) {
    const dtMs = log.columns.t[i] - log.columns.t[i - 1];
    if (dtMs <= 0) continue;
    const dx = (log.columns.px[i] - log.columns.px[i - 1]) / QUANT;
    const dy = (log.columns.py[i] - log.columns.py[i - 1]) / QUANT;
    addStep(acc, dx, dy, dtMs);

    const tx = log.columns.tx[i];
    const ty = log.columns.ty[i];
    if (tx !== -1 && ty !== -1) {
      acc.distToTargetSum += Math.hypot(log.columns.px[i] - tx, log.columns.py[i] - ty) / QUANT;
      acc.distToTargetCount++;
    }
  }
  return resultOf(acc, n, log.columns.t[n - 1] - log.columns.t[0]);
}

function computeV2(log: RoundLogV2): BehaviorStats | null {
  const n = log.columns.tUs.length;
  if (n < 2) return null;
  const width = log.canvas.width;
  const height = log.canvas.height;
  const acc = newAccumulator();
  const targets = log.targets;
  // 采样时间非递减：游标只向前推进，跳过已结束靶；下一靶未生成时处于空档。
  let cursor = 0;
  for (let i = 1; i < n; i++) {
    const dtMs = (log.columns.tUs[i] - log.columns.tUs[i - 1]) / 1000;
    if (dtMs <= 0) continue;
    const dx = (log.columns.x[i] - log.columns.x[i - 1]) * width;
    const dy = (log.columns.y[i] - log.columns.y[i - 1]) * height;
    addStep(acc, dx, dy, dtMs);

    const tUs = log.columns.tUs[i]!;
    while (cursor < targets.length && targets[cursor]!.endUs <= tUs) cursor++;
    const target = targets[cursor];
    if (target && target.spawnUs <= tUs) {
      const px = log.columns.x[i]! * width;
      const py = log.columns.y[i]! * height;
      acc.distToTargetSum += Math.hypot(px - target.x * width, py - target.y * height);
      acc.distToTargetCount++;
    }
  }
  return resultOf(acc, n, (log.columns.tUs[n - 1] - log.columns.tUs[0]) / 1000);
}

/**
 * 从行为日志派生轨迹指标。
 * 只在读取时计算；日志本身不存派生值，改口径不会让历史数据自相矛盾。
 * V1 保留量化像素列；V2 用归一化坐标按宽高还原 CSS px。
 */
export function computeBehavior(log: RoundLog): BehaviorStats | null {
  return log.schemaVersion === 2 ? computeV2(log) : computeV1(log);
}
