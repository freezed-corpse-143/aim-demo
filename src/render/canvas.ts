import type { CrosshairPreset, MotionFx, RenderFrame, Renderer } from "../model/types";
import { buildCrosshair, crosshairPreviewStyle, type Segment } from "./crosshair";
import { DEFAULT_HIT_FX, drawImpacts } from "./fx";

/** 物理像素尺寸：canvas.width/height 只接受整数。 */
export function computeSurface(w: number, h: number, dpr: number): { pixelW: number; pixelH: number } {
  return { pixelW: Math.round(w * dpr), pixelH: Math.round(h * dpr) };
}

/**
 * Canvas 2D 渲染器：清屏、目标、动效与参数化准星。
 * 所有坐标为画布 CSS px；DPR 只通过 setTransform 作用到物理像素。
 */
export function createCanvasRenderer(
  canvas: HTMLCanvasElement,
  opts: {
    crosshair: CrosshairPreset; background?: string; reducedMotion?: boolean; motionFx?: MotionFx;
    previewZoom?: number; image?: HTMLImageElement; brightness?: number;
    targetColor?: string; hollow?: boolean; marker?: boolean; contrast?: boolean;
  },
): Renderer {
  let ctx: CanvasRenderingContext2D | null = canvas.getContext("2d");
  if (!ctx) throw new Error("无法获取 Canvas 2D 上下文");
  let dpr = 1;
  let lastX = 0;
  let lastY = 0;
  let lastMs: number | null = null;
  let lastClicks: number | null = null;
  let shotMs = -Infinity;
  const trail = opts.reducedMotion ? undefined : opts.motionFx?.trail.enabled ? opts.motionFx.trail : undefined;
  // marks 是每点的单调进度：time 存局内时刻，length/hit 存累计路径长度（CSS px）。
  const TRAIL_CAP = 1024;
  const xs = new Float64Array(trail ? TRAIL_CAP : 0);
  const ys = new Float64Array(trail ? TRAIL_CAP : 0);
  const marks = new Float64Array(trail ? TRAIL_CAP : 0);
  let head = 0;
  let count = 0;
  let lastHits: number | null = null;

  /** 仅在 head=0 且写满时调用：保留 0,2,…,1022 与末点。 */
  const compactTrail = (): void => {
    let w = 0;
    for (let r = 0; r < TRAIL_CAP - 1; r += 2) {
      xs[w] = xs[r];
      ys[w] = ys[r];
      marks[w] = marks[r];
      w++;
    }
    xs[w] = xs[TRAIL_CAP - 1];
    ys[w] = ys[TRAIL_CAP - 1];
    marks[w] = marks[TRAIL_CAP - 1];
    count = w + 1;
  };

  const pushPoint = (x: number, y: number, progress: number): void => {
    if (head + count >= TRAIL_CAP) {
      if (head > 0) {
        // 头部已空出：整体前移保留全部有效采样，无需简化。
        xs.copyWithin(0, head, head + count);
        ys.copyWithin(0, head, head + count);
        marks.copyWithin(0, head, head + count);
        head = 0;
      } else {
        compactTrail();
      }
    }
    const i = head + count;
    xs[i] = x;
    ys[i] = y;
    marks[i] = progress;
    count++;
  };

  /** 从 a 到 b 的路径：线性或 Catmull-Rom 转贝塞尔。 */
  const traceSegment = (c: CanvasRenderingContext2D, a: number, b: number): void => {
    if (trail?.spline === "catmullRom") {
      const prev = a > head ? a - 1 : a;
      const next = b + 1 <= head + count - 1 ? b + 1 : b;
      c.bezierCurveTo(
        xs[a] + (xs[b] - xs[prev]) / 6, ys[a] + (ys[b] - ys[prev]) / 6,
        xs[b] - (xs[next] - xs[a]) / 6, ys[b] - (ys[next] - ys[a]) / 6,
        xs[b], ys[b],
      );
    } else {
      c.lineTo(xs[b], ys[b]);
    }
  };

  const drawTrail = (c: CanvasRenderingContext2D, nowMs: number): void => {
    if (!trail || count < 2) return;
    const last = head + count - 1;
    // 时间以当前时刻、距离以最新进度为端点；进度、裁剪、绘制同一口径。
    const end = trail.mode === "time" ? nowMs : marks[last];
    const budget = trail.mode === "time"
      ? trail.lengthMs
      : trail.mode === "length" ? trail.lengthPx : end - marks[head];
    if (!(budget > 0)) return;
    const cutoff = end - budget;
    if (trail.mode !== "hit") {
      // 丢弃段终点早于边界的旧段，保留裁剪起点供 length 插值。
      while (count >= 2 && marks[head + 1] <= cutoff) {
        head++;
        count--;
      }
    }
    const oldBlend = c.globalCompositeOperation;
    c.globalCompositeOperation = trail.blend === "additive" ? "lighter" : "source-over";
    c.strokeStyle = opts.crosshair.color;
    for (let i = head; i < last; i++) {
      const b = i + 1;
      const freshness = 1 - (end - marks[b]) / budget;
      c.globalAlpha = trail.opacityTo + (trail.opacityFrom - trail.opacityTo) * freshness;
      c.lineWidth = trail.widthToPx + (trail.widthFromPx - trail.widthToPx) * freshness;
      c.beginPath();
      // 只有 length 在旧端按弧长插值裁剪；time/hit 画整段。
      if (trail.mode === "length" && marks[i] < cutoff) {
        const f = (cutoff - marks[i]) / (marks[b] - marks[i]);
        c.moveTo(xs[i] + (xs[b] - xs[i]) * f, ys[i] + (ys[b] - ys[i]) * f);
        c.lineTo(xs[b], ys[b]);
      } else {
        c.moveTo(xs[i], ys[i]);
        traceSegment(c, i, b);
      }
      c.stroke();
    }
    c.globalCompositeOperation = oldBlend;
  };

  const fx = opts.marker === false
    ? { ...DEFAULT_HIT_FX, marker: { ...DEFAULT_HIT_FX.marker, enabled: false } }
    : DEFAULT_HIT_FX;
  const edge = opts.contrast ? crosshairPreviewStyle(opts.crosshair).background : undefined;
  const stroke = (segments: readonly Segment[], border?: string): void => {
    if (!ctx) return;
    for (const s of segments) {
      ctx.globalAlpha = border ? 1 : s.opacity;
      ctx.strokeStyle = border ?? s.color;
      ctx.lineWidth = s.widthPx + (border ? 2 : 0);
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
      // 先按设备像素清整块表面：CSS 尺寸 × DPR 可能与表面取整后差半个像素，
      // 只清 CSS 区域会在右/下边缘留下残影。
      c.setTransform(1, 0, 0, 1, 0, 0);
      c.clearRect(0, 0, canvas.width, canvas.height);
      if (opts.background !== undefined) {
        c.globalAlpha = 1;
        c.fillStyle = opts.background;
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
      const img = opts.image;
      const cover = !!img && img.naturalWidth > 0 && img.naturalHeight > 0;
      if (img && cover) {
        const k = Math.max(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
        const w = img.naturalWidth * k, h = img.naturalHeight * k;
        c.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
      }
      if (opts.brightness !== undefined) {
        const delta = opts.brightness - (cover ? 1 : 0.35);
        c.globalAlpha = Math.abs(delta);
        c.fillStyle = delta < 0 ? "#000" : "#fff";
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
      // 逻辑坐标系固定为 CSS px；DPR 缩放交给变换矩阵。
      c.setTransform(dpr, 0, 0, dpr, 0, 0);

      c.globalAlpha = 1;
      c.fillStyle = opts.targetColor ?? "#fff";
      for (const target of frame.targets) {
        c.beginPath();
        c.arc(target.x, target.y, target.radiusPx, 0, Math.PI * 2);
        if (opts.hollow) {
          c.lineWidth = 3;
          c.strokeStyle = c.fillStyle;
          c.stroke();
        } else c.fill();
      }

      drawImpacts(c, frame.impacts, frame.nowMs, {
        fx,
        reducedMotion: opts.reducedMotion === true,
      });

      const playing = frame.hud.state === "playing";
      const advancing = playing && lastMs !== null && frame.nowMs > lastMs;
      const speed = advancing
        ? Math.hypot(frame.crosshair.x - lastX, frame.crosshair.y - lastY) * 1000 / (frame.nowMs - lastMs!)
        : 0;
      const movement = opts.crosshair.error.movement;
      const firing = opts.crosshair.error.firing;
      if (playing && lastClicks !== null && frame.hud.clicks > lastClicks) shotMs = frame.nowMs;
      const recoil = playing ? Math.max(0, 1 - (frame.nowMs - shotMs) / 120) * 4 : 0;
      const spread = (movement.enabled ? speed * movement.multiplierPxPerPx : 0)
        + (firing.enabled ? recoil * firing.multiplierPxPerPx : 0);

      const rewound = !playing || (lastMs !== null && frame.nowMs < lastMs);
      if (rewound) {
        head = 0;
        count = 0;
        lastHits = null;
      }
      if (trail && playing && !rewound) {
        // hit：命中即清上段，从最新一次真实点击位置重新起段；空点、漏球不动。
        if (trail.mode === "hit" && frame.hud.hits > (lastHits ?? 0)) {
          // impacts 契约按时间升序，末项即最新一次点击。
          const anchor = frame.impacts[frame.impacts.length - 1];
          head = 0;
          count = 0;
          if (anchor) pushPoint(anchor.x, anchor.y, 0);
        }
        const tail = head + count - 1;
        if (!count || xs[tail] !== frame.crosshair.x || ys[tail] !== frame.crosshair.y) {
          // time 记时刻；length/hit 记累计路径长度，距离只在新增点时算一次。
          const progress = trail.mode === "time"
            ? frame.nowMs
            : count
              ? marks[tail] + Math.hypot(frame.crosshair.x - xs[tail], frame.crosshair.y - ys[tail])
              : 0;
          pushPoint(frame.crosshair.x, frame.crosshair.y, progress);
        }
      }
      drawTrail(c, frame.nowMs);
      lastX = frame.crosshair.x;
      lastY = frame.crosshair.y;
      lastMs = playing ? frame.nowMs : null;
      lastHits = playing ? frame.hud.hits : null;
      lastClicks = frame.hud.clicks;

      const geo = buildCrosshair(opts.crosshair, frame.crosshair, spread, frame.canvas.h, opts.previewZoom);
      if (edge) stroke(geo.outline.length ? geo.outline : geo.body, edge);
      stroke(geo.outline);
      stroke(geo.body);
      if (geo.dot) {
        if (edge) {
          const size = geo.dot.sizePx + 2;
          c.globalAlpha = 1;
          c.fillStyle = edge;
          c.fillRect(geo.dot.x - size / 2, geo.dot.y - size / 2, size, size);
        }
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
      head = 0;
      count = 0;
      lastMs = null;
      lastHits = null;
    },

    dispose(): void {
      head = 0;
      count = 0;
      lastHits = null;
      ctx = null;
    },
  };
}
