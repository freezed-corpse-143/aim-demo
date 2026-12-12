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

/**
 * 在归一化 region 内均匀取点并换算成画布 CSS px。
 * 与场上的目标距离小于 minDistancePx 时重试；32 次仍不满足则放宽返回最后一次结果，
 * 避免在目标密集/区域过小时死循环。
 */
export function pickSpawnPosition(
  spawner: SpawnerConfig,
  rng: () => number,
  canvas: { w: number; h: number },
  alive: TargetView[],
): { x: number; y: number } {
  const { region, minDistancePx } = spawner.placement;
  const left = (region.cx - region.w / 2) * canvas.w;
  const top = (region.cy - region.h / 2) * canvas.h;
  const width = region.w * canvas.w;
  const height = region.h * canvas.h;
  const minSq = minDistancePx * minDistancePx;

  let x = left + width / 2;
  let y = top + height / 2;
  for (let attempt = 0; attempt < MAX_PLACEMENT_ATTEMPTS; attempt++) {
    x = left + rng() * width;
    y = top + rng() * height;
    const clear = alive.every((view) => {
      const dx = view.x - x;
      const dy = view.y - y;
      return dx * dx + dy * dy >= minSq;
    });
    if (clear) break;
  }
  return { x, y };
}

/** 目标当前半径：有 sizeCurve 时在 overMs 内插值并截断，否则用固定半径。 */
export function currentRadiusPx(spec: TargetSpec, ageMs: number): number {
  const curve = spec.sizeCurve;
  if (!curve) return spec.radiusPx;

  const t = curve.overMs <= 0 ? 1 : Math.min(1, Math.max(0, ageMs / curve.overMs));
  const eased = curve.easing === "easeOut" ? 1 - (1 - t) * (1 - t) : t;
  return curve.fromPx + (curve.toPx - curve.fromPx) * eased;
}
