import type { SpawnerConfig, TargetSpec, TargetView } from "../model/types";

/**
 * cycle 抽取的游标按 SpawnerConfig 对象隔离：同一局内顺序推进，
 * 不同会话/不同配置互不影响，且不使用 Math.random，测试可完全确定。
 */
const cycleCursors = new WeakMap<SpawnerConfig, number>();

const MAX_PLACEMENT_ATTEMPTS = 32;

/** 重置 cycle 游标；restart 时保证每局从池首开始。 */
export function resetTargetCycle(spawner: SpawnerConfig): void {
  cycleCursors.delete(spawner);
}

/** 按 targetPick 从靶点池抽取一种属性。weighted 用传入 rng，cycle 用对象内游标。 */
export function pickTargetSpec(spawner: SpawnerConfig, rng: () => number): TargetSpec {
  const targets = spawner.targets;
  if (targets.length === 0) throw new Error("spawner.targets 不能为空");

  if (spawner.targetPick === "cycle") {
    const cursor = cycleCursors.get(spawner) ?? 0;
    cycleCursors.set(spawner, cursor + 1);
    return targets[cursor % targets.length];
  }

  let total = 0;
  for (const target of targets) total += target.weight;
  if (!(total > 0)) return targets[0];

  let roll = rng() * total;
  for (const target of targets) {
    roll -= target.weight;
    if (roll < 0) return target;
  }
  // 浮点尾差（rng 返回接近 1）兜底到最后一项。
  return targets[targets.length - 1];
}

type Point = { x: number; y: number };
interface Rect { left: number; top: number; right: number; bottom: number; width: number; height: number }

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** 归一化 region 换算成 CSS px，并与画布求交，保证生成点始终在区域内且不越出画布。 */
function placementRect(region: SpawnerConfig["placement"]["region"], canvas: { w: number; h: number }): Rect {
  const left = clamp((region.cx - region.w / 2) * canvas.w, 0, canvas.w);
  const right = clamp((region.cx + region.w / 2) * canvas.w, 0, canvas.w);
  const top = clamp((region.cy - region.h / 2) * canvas.h, 0, canvas.h);
  const bottom = clamp((region.cy + region.h / 2) * canvas.h, 0, canvas.h);
  return {
    left,
    top,
    right: Math.max(left, right),
    bottom: Math.max(top, bottom),
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

function clearOfAlive(alive: TargetView[], x: number, y: number, minSq: number): boolean {
  return alive.every((view) => {
    const dx = view.x - x;
    const dy = view.y - y;
    return dx * dx + dy * dy >= minSq;
  });
}

/** 区域均匀采样；minDistancePx 不满足时最多重试 32 次后放宽。 */
function pickUniform(rect: Rect, rng: () => number, alive: TargetView[], minSq: number): Point {
  let x = rect.left + rect.width / 2;
  let y = rect.top + rect.height / 2;
  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    x = rect.left + rng() * rect.width;
    y = rect.top + rng() * rect.height;
    if (clearOfAlive(alive, x, y, minSq)) break;
  }
  return { x, y };
}

/** 圆内均匀采样（sqrt 半径修正面积权重）；有效半径受区域半宽/半高限制。 */
function pickCircle(
  rect: Rect,
  radiusPx: number,
  rng: () => number,
  alive: TargetView[],
  minSq: number,
): Point {
  const cx = (rect.left + rect.right) / 2;
  const cy = (rect.top + rect.bottom) / 2;
  const radius = Math.min(Math.max(0, radiusPx), rect.width / 2, rect.height / 2);
  let x = cx;
  let y = cy;
  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    const angle = rng() * Math.PI * 2;
    const r = Math.sqrt(rng()) * radius;
    x = clamp(cx + Math.cos(angle) * r, rect.left, rect.right);
    y = clamp(cy + Math.sin(angle) * r, rect.top, rect.bottom);
    if (clearOfAlive(alive, x, y, minSq)) break;
  }
  return { x, y };
}

/**
 * 单轴约束：在可行区间 [prev-t, prev+t] ∩ region 内直接均匀采样，
 * 因此正常同区域内始终能精确满足阈值（阈值 0 即固定该坐标）。
 */
function pickAxis(
  axis: "x" | "y",
  rect: Rect,
  previous: Point | null,
  thresholdPx: number,
  rng: () => number,
  alive: TargetView[],
  minSq: number,
): Point {
  let xLo = rect.left;
  let xHi = rect.right;
  let yLo = rect.top;
  let yHi = rect.bottom;
  if (previous) {
    const t = Math.max(0, thresholdPx);
    if (axis === "x") {
      xLo = Math.max(rect.left, previous.x - t);
      xHi = Math.min(rect.right, previous.x + t);
      if (xLo > xHi) xLo = xHi = clamp(previous.x, rect.left, rect.right);
    } else {
      yLo = Math.max(rect.top, previous.y - t);
      yHi = Math.min(rect.bottom, previous.y + t);
      if (yLo > yHi) yLo = yHi = clamp(previous.y, rect.top, rect.bottom);
    }
  }
  let x = (xLo + xHi) / 2;
  let y = (yLo + yHi) / 2;
  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    x = xLo + rng() * (xHi - xLo);
    y = yLo + rng() * (yHi - yLo);
    if (clearOfAlive(alive, x, y, minSq)) break;
  }
  return { x, y };
}

/**
 * 欧氏距离约束：先区域采样，32 次未满足约束时回落到区域内离上一靶最近的点
 * （上一靶通常就在区域内，即上一靶本身，距离 0）；若上一靶在区域外则取矩形内最近点，
 * 这是几何上最小可能距离，约束本身不可行时也给出最小偏差。
 */
function pickDistance(
  rect: Rect,
  previous: Point | null,
  thresholdPx: number,
  rng: () => number,
  alive: TargetView[],
  minSq: number,
): Point {
  if (!previous) return pickUniform(rect, rng, alive, minSq);
  const t = Math.max(0, thresholdPx);
  const tSq = t * t;
  let x = rect.left + rect.width / 2;
  let y = rect.top + rect.height / 2;
  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    x = rect.left + rng() * rect.width;
    y = rect.top + rng() * rect.height;
    const dx = x - previous.x;
    const dy = y - previous.y;
    if (dx * dx + dy * dy <= tSq && clearOfAlive(alive, x, y, minSq)) break;
  }
  const dx = x - previous.x;
  const dy = y - previous.y;
  if (dx * dx + dy * dy > tSq) {
    x = clamp(previous.x, rect.left, rect.right);
    y = clamp(previous.y, rect.top, rect.bottom);
  }
  return { x, y };
}

/**
 * 按 placement.strategy 取生成位置。previous 是上一生成（按生成顺序）的位置，
 * 与当前存活目标无关；首靶（previous=null）不受相邻变化限制。
 * uniform/center 保持原语义；circle 为中心圆均匀采样；x/y/distance 保证可行时满足阈值。
 */
export function pickSpawnPosition(
  spawner: SpawnerConfig,
  rng: () => number,
  canvas: { w: number; h: number },
  alive: TargetView[],
  previous: Point | null = null,
): { x: number; y: number } {
  const { placement } = spawner;
  const rect = placementRect(placement.region, canvas);
  const minSq = placement.minDistancePx * placement.minDistancePx;
  switch (placement.strategy) {
    case "circle":
      return pickCircle(rect, placement.circleRadiusPx ?? 0, rng, alive, minSq);
    case "x":
      return pickAxis("x", rect, previous, placement.maxDeltaXPx ?? 0, rng, alive, minSq);
    case "y":
      return pickAxis("y", rect, previous, placement.maxDeltaYPx ?? 0, rng, alive, minSq);
    case "distance":
      return pickDistance(rect, previous, placement.maxDistancePx ?? 0, rng, alive, minSq);
    default:
      return pickUniform(rect, rng, alive, minSq);
  }
}

/** 目标当前半径：有 sizeCurve 时在 overMs 内插值并截断，否则用固定半径。 */
export function currentRadiusPx(spec: TargetSpec, ageMs: number): number {
  const curve = spec.sizeCurve;
  if (!curve) return spec.radiusPx;

  const t = curve.overMs <= 0 ? 1 : Math.min(1, Math.max(0, ageMs / curve.overMs));
  const eased = curve.easing === "easeOut" ? 1 - (1 - t) * (1 - t) : t;
  return curve.fromPx + (curve.toPx - curve.fromPx) * eased;
}
