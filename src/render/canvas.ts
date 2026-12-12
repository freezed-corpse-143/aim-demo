import type { CrosshairPreset, RenderFrame, Renderer } from "../model/types";
import { buildCrosshair, type Segment } from "./crosshair";
import { DEFAULT_HIT_FX, drawImpacts } from "./fx";

/** 物理像素尺寸：canvas.width/height 只接受整数。 */
export function computeSurface(w: number, h: number, dpr: number): { pixelW: number; pixelH: number } {
  return { pixelW: Math.round(w * dpr), pixelH: Math.round(h * dpr) };
}

/**
 * Canvas 2D 渲染器（M10 最小版）：只做清屏、目标圆与参数化准星。
 * 所有坐标为画布 CSS px；DPR 只通过 setTransform 作用到物理像素。
 */
export function createCanvasRenderer(
  canvas: HTMLCanvasElement,
  opts: { crosshair: CrosshairPreset; background?: string; reducedMotion?: boolean },
): Renderer {
  let ctx: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (!ctx) throw new Error("无法获取 Canvas 2D 上下文");
  let dpr = 1;

  const stroke = (segments: readonly Segment[]): void => {
    if (!ctx) return;
    for (const s of segments) {
      ctx.globalAlpha = s.opacity;
      ctx.strokeStyle = s.color;
      ctx.lineWidth = s.widthPx;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    }
  };

  return {
    render(frame: RenderFrame): void {
      const c = ctx;
      if (!c) return;
      const { w, h } = frame.canvas;
      // 先按设备像素清整块表面：CSS 尺寸 × DPR 可能与表面取整后差半个像素，
      // 只清 CSS 区域会在右/下边缘留下残影。
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      if (opts.background !== undefined) {
        c.globalAlpha = 1;
        c.fillStyle = opts.background;
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
      // 逻辑坐标系固定为 CSS px；DPR 缩放交给变换矩阵。
      c.setTransform(dpr, 0, 0, dpr, 0, 0);

      c.globalAlpha = 1;
      c.fillStyle = "#fff";
      for (const target of frame.targets) {
        c.beginPath();
        c.arc(target.x, target.y, target.radiusPx, 0, Math.PI * 2);
        c.fill();
      }

      drawImpacts(c, frame.impacts, frame.nowMs, {
        fx: DEFAULT_HIT_FX,
        reducedMotion: opts.reducedMotion === true,
      });

      const geo = buildCrosshair(opts.crosshair, frame.crosshair);
      stroke(geo.outline);
      stroke(geo.body);
      if (geo.dot) {
        c.globalAlpha = geo.dot.opacity;
        c.fillStyle = opts.crosshair.color;
        const half = geo.dot.sizePx / 2;
        c.fillRect(geo.dot.x - half, geo.dot.y - half, geo.dot.sizePx, geo.dot.sizePx);
      }
      // 复位，避免外部复用同一上下文时继承 alpha。
      c.globalAlpha = 1;
    },

    resize(w: number, h: number): void {
      if (!ctx) return;
      dpr = globalThis.devicePixelRatio ?? 1;
      const { pixelW, pixelH } = computeSurface(w, h, dpr);
      canvas.width = pixelW;
      canvas.height = pixelH;
    },

    dispose(): void {
      ctx = null;
    },
  };
}
