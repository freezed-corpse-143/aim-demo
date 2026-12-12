import type { HitFx, Impact } from "../model/types";

/** 环形特效的基础半径（画布 CSS px），实际半径再乘 scale。 */
export const BASE_RADIUS_PX = 24;

/** marker 单臂长度与线宽（CSS px）；单臂长度再乘 scale。 */
const MARKER_HALF_PX = 14;
const MARKER_WIDTH_PX = 2;

/** 无障碍模式下 marker 的静止显示时长。 */
const REDUCED_MOTION_MS = 120;

/** 单帧最多处理的命中数：更早的动画已基本结束。 */
const MAX_IMPACTS = 8;

export const DEFAULT_HIT_FX: HitFx = {
  schemaVersion: 1,
  id: "fx_standard",
  marker: {
    enabled: true,
    color: "#ffffff",
    scaleFrom: 0.6,
    scaleTo: 1.2,
    rotateDeg: 45,
    durationMs: 180,
    easing: "easeOut",
    style: "cross",
  },
  ring: {
    enabled: true,
    fromScale: 0.4,
    toScale: 2.4,
    widthPx: 2,
    durationMs: 320,
    easing: "easeOut",
  },
  burst: {
    enabled: false,
    count: 0,
    speedPxPerSec: 0,
    spreadDeg: 0,
    gravityPxPerSec2: 0,
    lifetimeMs: 0,
    sizePx: 0,
  },
  freezeMs: 0,
  shakePx: 0,
};

/** 绘制所需的最小 2D 上下文，便于测试用 fake ctx。 */
export interface FxContext {
  globalAlpha: number;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  beginPath(): void;
  arc(x: number, y: number, radius: number, start: number, end: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
}

export interface DrawImpactsOptions {
  fx: HitFx;
  reducedMotion?: boolean;
}

/**
 * 动画进度：0..1。ageMs<=0 返回 0，达到时长返回 1，其余按 easing 映射。
 */
export function impactProgress(ageMs: number, durationMs: number, easing: string): number {
  if (!(durationMs > 0) || ageMs <= 0) return 0;
  if (ageMs >= durationMs) return 1;
  const t = ageMs / durationMs;
  if (easing === "linear") return t;
  if (easing === "easeOutBack") {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    const v = 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
    // easeOutBack 有回弹过冲，进度契约要求落在 0..1。
    return v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return 1 - (1 - t) ** 3;
}

/** 命中特效着色器（ring -> marker）；burst/freeze/shake 留待后续切片。 */
export function drawImpacts(
  ctx: FxContext,
  impacts: readonly Impact[],
  nowMs: number,
  opts: DrawImpactsOptions,
): void {
  const { fx } = opts;
  const reduced = opts.reducedMotion === true;
  const maxAge = reduced
    ? REDUCED_MOTION_MS
    : Math.max(fx.marker.durationMs, fx.ring.durationMs);

  for (const impact of impacts.slice(-MAX_IMPACTS)) {
    const age = nowMs - impact.tMs;
    if (age < 0 || age > maxAge) continue;

    if (reduced) {
      if (fx.marker.enabled) drawMarker(ctx, impact, fx, 1, 0.9);
      continue;
    }

    if (fx.ring.enabled && age <= fx.ring.durationMs) {
      const eased = impactProgress(age, fx.ring.durationMs, fx.ring.easing);
      ctx.globalAlpha = 1 - eased;
      ctx.strokeStyle = fx.marker.color;
      ctx.lineWidth = fx.ring.widthPx;
      ctx.beginPath();
      ctx.arc(
        impact.x,
        impact.y,
        BASE_RADIUS_PX * (fx.ring.fromScale + (fx.ring.toScale - fx.ring.fromScale) * eased),
        0,
        Math.PI * 2,
      );
      ctx.stroke();
    }

    if (fx.marker.enabled && age <= fx.marker.durationMs) {
      const eased = impactProgress(age, fx.marker.durationMs, fx.marker.easing);
      const scale = fx.marker.scaleFrom + (fx.marker.scaleTo - fx.marker.scaleFrom) * eased;
      drawMarker(ctx, impact, fx, scale, 1 - eased);
    }
  }
}

function drawMarker(
  ctx: FxContext,
  impact: Impact,
  fx: HitFx,
  scale: number,
  alpha: number,
): void {
  const rad = (fx.marker.rotateDeg * Math.PI) / 180;
  const half = MARKER_HALF_PX * scale;
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = fx.marker.color;
  ctx.lineWidth = MARKER_WIDTH_PX;
  // 两臂互相垂直：rotateDeg=0 是「+」，45° 是「×」。
  for (const dir of [rad, rad + Math.PI / 2]) {
    const dx = Math.cos(dir) * half;
    const dy = Math.sin(dir) * half;
    ctx.beginPath();
    ctx.moveTo(impact.x - dx, impact.y - dy);
    ctx.lineTo(impact.x + dx, impact.y + dy);
    ctx.stroke();
  }
}
