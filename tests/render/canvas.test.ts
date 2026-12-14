import { afterEach, describe, expect, it } from "vitest";
import { computeSurface, createCanvasRenderer } from "../../src/render/canvas";
import type { CrosshairPreset, MotionFx, RenderFrame } from "../../src/model/types";

function preset(): CrosshairPreset {
  const line = {
    visible: true,
    segments: 4 as const,
    lengthPx: 10,
    thicknessPx: 2,
    offsetPx: 4,
    opacity: 1,
    rotationDeg: 0 as const,
  };
  return {
    schemaVersion: 1,
    id: "test",
    name: "test",
    color: "#00ff00",
    scaleWithResolution: false,
    outline: { enabled: false, thicknessPx: 1, opacity: 1 },
    dot: { visible: false, thicknessPx: 3, opacity: 1 },
    inner: line,
    outer: { ...line, visible: false },
    error: {
      movement: { enabled: false, multiplierPxPerPx: 0 },
      firing: { enabled: false, multiplierPxPerPx: 0 },
    },
  };
}

interface Call {
  op: string;
  args: unknown[];
}

function fakeCanvas(): { canvas: HTMLCanvasElement; calls: Call[]; size: { w: number; h: number } } {
  const calls: Call[] = [];
  const size = { w: 0, h: 0 };
  const record =
    (op: string) =>
    (...args: unknown[]): void => {
      calls.push({ op, args });
    };
  let alpha = 1;
  let width = 1;
  const ctx = {
    get globalAlpha() { return alpha; },
    set globalAlpha(value: number) { alpha = value; },
    strokeStyle: "",
    fillStyle: "",
    globalCompositeOperation: "source-over",
    get lineWidth() { return width; },
    set lineWidth(value: number) { width = value; },
    setTransform: record("setTransform"),
    clearRect: record("clearRect"),
    fillRect: record("fillRect"),
    beginPath: record("beginPath"),
    arc: record("arc"),
    fill: record("fill"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    drawImage: record("drawImage"),
    stroke: () => calls.push({ op: "stroke", args: [alpha, width] }),
  };
  const canvas = {
    getContext: () => ctx,
    get width() {
      return size.w;
    },
    set width(v: number) {
      size.w = v;
    },
    get height() {
      return size.h;
    },
    set height(v: number) {
      size.h = v;
    },
  } as unknown as HTMLCanvasElement;
  return { canvas, calls, size };
}

function motionFx(
  mode: "hit" | "length" | "time" = "time",
  over: Partial<MotionFx["trail"]> = {},
): MotionFx {
  return {
    schemaVersion: 1,
    id: "trail",
    trail: {
      enabled: true, mode, lengthMs: 500, lengthPx: 200,
      widthFromPx: 3, widthToPx: 1,
      opacityFrom: 0.8, opacityTo: 0.2,
      blend: "normal", spline: "linear",
      ...over,
    },
    lag: { enabled: false, follow: 1 },
    kick: { enabled: false, pxPerHit: 0, decayMs: 0, axis: "up" },
  };
}

/** 不画任何准星线，令调用记录只含轨迹。 */
function barePreset(): CrosshairPreset {
  const p = preset();
  p.inner.visible = false;
  return p;
}

function frame(over: Partial<RenderFrame> = {}): RenderFrame {
  return {
    canvas: { w: 1440, h: 900 },
    crosshair: { x: 100, y: 200 },
    targets: [],
    hud: { state: "playing", remainingMs: 1000, countdown: null, hits: 0, clicks: 0, accuracy: 0 },
    nowMs: 0,
    impacts: [],
    ...over,
  };
}

const ops = (calls: Call[], op: string): unknown[][] =>
  calls.filter((c) => c.op === op).map((c) => c.args);

/** 离屏画布：记录 document.createElement("canvas") 次数、烘焙命令与不透明度探测。 */
function fakeDocument(): { calls: Call[]; stat: { created: number }; size: { w: number; h: number } } {
  const calls: Call[] = [];
  const record =
    (op: string) =>
    (...args: unknown[]): void => {
      calls.push({ op, args });
    };
  const size = { w: 0, h: 0 };
  const stat = { created: 0 };
  const ctx: Record<string, unknown> = {
    globalAlpha: 1,
    fillStyle: "",
    globalCompositeOperation: "source-over",
    setTransform: record("setTransform"),
    clearRect: record("clearRect"),
    fillRect: record("fillRect"),
    drawImage: record("drawImage"),
    // 模拟 1×1 读回：rgba(...) 视为半透明，其余颜色不透明。
    getImageData: (...args: unknown[]) => {
      calls.push({ op: "getImageData", args });
      const alpha = String(ctx.fillStyle).includes("rgba(") ? 128 : 255;
      return { data: [0, 0, 0, alpha] };
    },
  };
  const el = {
    getContext: () => ctx,
    get width() {
      return size.w;
    },
    set width(v: number) {
      size.w = v;
    },
    get height() {
      return size.h;
    },
    set height(v: number) {
      size.h = v;
    },
  };
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => {
        stat.created++;
        return el;
      },
    },
  });
  return { calls, stat, size };
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "devicePixelRatio");
  Reflect.deleteProperty(globalThis, "document");
});

describe("computeSurface", () => {
  it("1440×900 @1.5 得到 2160×1350", () => {
    expect(computeSurface(1440, 900, 1.5)).toEqual({ pixelW: 2160, pixelH: 1350 });
  });

  it("非整数 DPR 有小数时取整", () => {
    expect(computeSurface(1000, 700, 1.25)).toEqual({ pixelW: 1250, pixelH: 875 });
    expect(computeSurface(1001, 701, 1.25)).toEqual({ pixelW: 1251, pixelH: 876 });
    expect(computeSurface(1440, 900, 1.1)).toEqual({ pixelW: 1584, pixelH: 990 });
  });
});

describe("createCanvasRenderer", () => {
  it("预览可将一像素中心点放大，同时不改变训练画布的原始尺寸", () => {
    const p = preset();
    p.dot = { visible: true, thicknessPx: 1, opacity: 1 };
    p.inner.visible = false;
    const preview = fakeCanvas();
    createCanvasRenderer(preview.canvas, { crosshair: p, previewZoom: 6 })
      .render(frame({ canvas: { w: 200, h: 200 }, crosshair: { x: 100, y: 100 } }));
    expect(ops(preview.calls, "fillRect")).toContainEqual([97, 97, 6, 6]);

    const training = fakeCanvas();
    createCanvasRenderer(training.canvas, { crosshair: p })
      .render(frame({ canvas: { w: 200, h: 200 }, crosshair: { x: 100, y: 100 } }));
    expect(ops(training.calls, "fillRect")).toContainEqual([99.5, 99.5, 1, 1]);
  });

  it("resize 按 devicePixelRatio 设置物理尺寸", () => {
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 2, configurable: true });
    const { canvas, size } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset() });
    r.resize(1440, 900);
    expect(size).toEqual({ w: 2880, h: 1800 });
  });

  it("render 以 DPR 变换并在 CSS 坐标清屏、画目标与准星", () => {
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 1.5, configurable: true });
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#123456" });
    r.resize(1440, 900);
    r.render(
      frame({
        targets: [
          {
            id: "t1",
            specId: "s",
            x: 300,
            y: 400,
            radiusPx: 20,
            bornAtMs: 0,
            hits: 0,
          },
        ],
      }),
    );
    // 先按设备像素清整块表面，再切到 CSS 坐标系绘制。
    expect(ops(calls, "setTransform")[0]).toEqual([1, 0, 0, 1, 0, 0]);
    expect(ops(calls, "setTransform")[1]).toEqual([1.5, 0, 0, 1.5, 0, 0]);
    expect(ops(calls, "clearRect")[0]).toEqual([0, 0, 2160, 1350]);
    expect(ops(calls, "fillRect")[0]).toEqual([0, 0, 2160, 1350]);
    expect(ops(calls, "arc")[0]).toEqual([300, 400, 20, 0, Math.PI * 2]);
    // 准星中心 (100,200)，内线 offset 4 / length 10：上方线 (100,196)→(100,186)。
    expect(ops(calls, "moveTo")[0]).toEqual([100, 196]);
    expect(ops(calls, "lineTo")[0]).toEqual([100, 186]);
    expect(ops(calls, "stroke")).toHaveLength(4);
  });

  it("绘制顺序:目标圆 -> 命中特效 -> 准星", () => {
    Object.defineProperty(globalThis, "devicePixelRatio", { value: 1, configurable: true });
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset() });
    r.resize(100, 100);
    r.render(
      frame({
        targets: [{ id: "t1", specId: "s", x: 300, y: 400, radiusPx: 20, bornAtMs: 0, hits: 0 }],
        impacts: [{ x: 500, y: 300, tMs: 0, targetId: "t1" }],
      }),
    );
    const arcs = ops(calls, "arc");
    expect(arcs[0]).toEqual([300, 400, 20, 0, Math.PI * 2]);
    expect(arcs[1][0]).toBe(500);
    const ringIdx = calls.findIndex((c) => c.op === "arc" && c.args[0] === 500);
    // marker 两臂以 rotateDeg 旋转，按「离命中中心不超过臂长」定位。
    const markerIdx = calls.findIndex(
      (c) =>
        c.op === "moveTo" &&
        Math.hypot((c.args[0] as number) - 500, (c.args[1] as number) - 300) < 20,
    );
    const crossIdx = calls.findIndex(
      (c) => c.op === "lineTo" && c.args[0] === 100 && c.args[1] === 186,
    );
    expect(ringIdx).toBeLessThan(markerIdx);
    expect(markerIdx).toBeLessThan(crossIdx);
  });

  it("移动仅张开内线；停止后内线回到原位，外线不动", () => {
    const { canvas, calls } = fakeCanvas();
    const p = preset();
    p.outer = { ...p.inner, offsetPx: 20 };
    p.error.movement = { enabled: true, multiplierPxPerPx: 0.05 };
    const r = createCanvasRenderer(canvas, { crosshair: p });
    r.render(frame());
    calls.length = 0;
    r.render(frame({ nowMs: 100, crosshair: { x: 110, y: 200 } }));
    expect(ops(calls, "moveTo")[0]).toEqual([110, 191]); // speed 100 px/s → spread 5
    expect(ops(calls, "moveTo")[4]).toEqual([110, 180]); // outer offset 20
    calls.length = 0;
    r.render(frame({ nowMs: 200, crosshair: { x: 110, y: 200 } }));
    expect(ops(calls, "moveTo")[0]).toEqual([110, 196]);
    expect(ops(calls, "moveTo")[4]).toEqual([110, 180]);
  });

  it("点击数增加时开火张开内线，随后回落；空枪也触发", () => {
    const { canvas, calls } = fakeCanvas();
    const p = preset();
    p.outer = { ...p.inner, offsetPx: 20 };
    p.error.firing = { enabled: true, multiplierPxPerPx: 2 };
    const r = createCanvasRenderer(canvas, { crosshair: p });
    r.render(frame());
    calls.length = 0;
    r.render(frame({ nowMs: 100, hud: { ...frame().hud, clicks: 1 } }));
    expect(ops(calls, "moveTo")[0]).toEqual([100, 188]); // recoil 4 px × 2
    expect(ops(calls, "moveTo")[4]).toEqual([100, 180]);
    calls.length = 0;
    r.render(frame({ nowMs: 250, hud: { ...frame().hud, clicks: 1 } }));
    expect(ops(calls, "moveTo")[0]).toEqual([100, 196]);
  });

  it("时间模式按窗口保留全部采样并淡出", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      motionFx: motionFx("time", { lengthMs: 500 }),
    });
    for (let n = 0; n <= 4; n++) r.render(frame({ nowMs: n * 50, crosshair: { x: 100 + n * 10, y: 200 } }));
    calls.length = 0;
    r.render(frame({ nowMs: 210, crosshair: { x: 140, y: 200 } }));
    expect(ops(calls, "moveTo")).toEqual([[100, 200], [110, 200], [120, 200], [130, 200]]);
    const strokes = ops(calls, "stroke");
    expect(strokes).toHaveLength(4);
    // 越新越不透明、越粗。
    expect(strokes[0][0] as number).toBeLessThan(strokes[3][0] as number);
    expect(strokes[0][1] as number).toBeLessThan(strokes[3][1] as number);
  });

  it("时间模式静止超过窗口即过期；久停再动从停点画出首段", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      motionFx: motionFx("time", { lengthMs: 500 }),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({ nowMs: 50, crosshair: { x: 110, y: 200 } }));
    calls.length = 0;
    r.render(frame({ nowMs: 650, crosshair: { x: 110, y: 200 } }));
    expect(ops(calls, "stroke")).toHaveLength(0);
    calls.length = 0;
    r.render(frame({ nowMs: 700, crosshair: { x: 120, y: 200 } }));
    // 新段按段终点（移动时刻）计龄，停点虽早，再动首段仍即刻可见。
    expect(ops(calls, "moveTo")).toEqual([[110, 200]]);
    expect(ops(calls, "lineTo")).toEqual([[120, 200]]);
    expect(ops(calls, "stroke")).toHaveLength(1);
  });

  it("时间模式按段终点计龄：停顿 490ms 后移动的新段仍有完整窗口", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      motionFx: motionFx("time", { lengthMs: 500 }),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({ nowMs: 10, crosshair: { x: 110, y: 200 } }));
    r.render(frame({ nowMs: 500, crosshair: { x: 120, y: 200 } }));
    calls.length = 0;
    r.render(frame({ nowMs: 900, crosshair: { x: 120, y: 200 } }));
    // A→B 已过期；B→C 距其终点仅 400ms，仍在窗口内。
    expect(ops(calls, "moveTo")).toEqual([[110, 200]]);
    expect(ops(calls, "lineTo")).toEqual([[120, 200]]);
    calls.length = 0;
    r.render(frame({ nowMs: 1001, crosshair: { x: 120, y: 200 } }));
    expect(ops(calls, "stroke")).toHaveLength(0);
  });

  it("长度模式按弯折路径累计弧长裁剪，不随时间消失", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      motionFx: motionFx("length", { lengthPx: 250 }),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({ nowMs: 50, crosshair: { x: 250, y: 200 } }));
    r.render(frame({ nowMs: 100, crosshair: { x: 250, y: 350 } }));
    calls.length = 0;
    r.render(frame({ nowMs: 100, crosshair: { x: 250, y: 350 } }));
    // 弯折折线总长 300，预算 250：旧端沿第一段在 x=150 处插值裁掉。
    expect(ops(calls, "moveTo")).toEqual([[150, 200], [250, 200]]);
    expect(ops(calls, "lineTo")).toEqual([[250, 200], [250, 350]]);
    calls.length = 0;
    r.render(frame({ nowMs: 60000, crosshair: { x: 250, y: 350 } }));
    expect(ops(calls, "stroke")).toHaveLength(2);
  });

  it("固定长度模式不因命中清空轨迹", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      marker: false,
      motionFx: motionFx("length", { lengthPx: 250 }),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({ nowMs: 50, crosshair: { x: 250, y: 200 } }));
    r.render(frame({ nowMs: 100, crosshair: { x: 250, y: 350 } }));
    calls.length = 0;
    r.render(frame({
      nowMs: 120,
      crosshair: { x: 250, y: 350 },
      hud: { ...frame().hud, hits: 1, clicks: 2 },
      impacts: [{ x: 250, y: 350, tMs: 110, targetId: "t1" }],
    }));
    expect(ops(calls, "moveTo")).toEqual([[150, 200], [250, 200]]);
  });

  it("命中模式从开局位置起画，空点不清空，命中从真实点击位置重新起段", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      marker: false,
      motionFx: motionFx("hit"),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({ nowMs: 50, crosshair: { x: 120, y: 200 } }));
    expect(ops(calls, "moveTo")).toEqual([[100, 200]]);
    calls.length = 0;
    // 空枪只增加 clicks，轨迹保持。
    r.render(frame({
      nowMs: 70,
      crosshair: { x: 120, y: 200 },
      hud: { ...frame().hud, clicks: 1 },
    }));
    expect(ops(calls, "moveTo")).toEqual([[100, 200]]);
    calls.length = 0;
    // 命中：旧段清掉，以 impact 的真实点击位置 (300,400) 起段；准星已到 (400,400)。
    r.render(frame({
      nowMs: 100,
      crosshair: { x: 400, y: 400 },
      hud: { ...frame().hud, hits: 1, clicks: 2 },
      impacts: [{ x: 300, y: 400, tMs: 90, targetId: "t1" }],
    }));
    expect(ops(calls, "moveTo")).toEqual([[300, 400]]);
    expect(ops(calls, "lineTo")).toEqual([[400, 400]]);
  });

  it("跨帧多次命中只以最新点击位置为锚点", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      marker: false,
      motionFx: motionFx("hit"),
    });
    r.render(frame({ nowMs: 0, crosshair: { x: 100, y: 200 } }));
    r.render(frame({
      nowMs: 100,
      crosshair: { x: 400, y: 400 },
      hud: { ...frame().hud, hits: 2, clicks: 3 },
      impacts: [
        { x: 300, y: 300, tMs: 60, targetId: "t1" },
        { x: 400, y: 400, tMs: 80, targetId: "t2" },
      ],
    }));
    calls.length = 0;
    r.render(frame({
      nowMs: 120,
      crosshair: { x: 450, y: 400 },
      hud: { ...frame().hud, hits: 2, clicks: 3 },
    }));
    expect(ops(calls, "moveTo")).toEqual([[400, 400]]);
  });

  it("首次 playing 已有命中时也从最新点击位置起段", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      marker: false,
      motionFx: motionFx("hit"),
    });
    r.render(frame({
      nowMs: 0,
      crosshair: { x: 400, y: 400 },
      hud: { ...frame().hud, hits: 1, clicks: 1 },
      impacts: [{ x: 300, y: 300, tMs: 0, targetId: "t1" }],
    }));
    // 锚点与准星不同：首帧应从真实点击位置 (300,300) 起段。
    expect(ops(calls, "moveTo")).toEqual([[300, 300]]);
    expect(ops(calls, "lineTo")).toEqual([[400, 400]]);
  });

  it("长轨迹简化不丢起点，最新位置仍在", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, {
      crosshair: barePreset(),
      motionFx: motionFx("hit"),
    });
    for (let n = 0; n < 1500; n++) {
      r.render(frame({ nowMs: n, crosshair: { x: 100 + n, y: 200 } }));
      calls.length = 0;
    }
    r.render(frame({ nowMs: 1500, crosshair: { x: 1600, y: 200 } }));
    expect(ops(calls, "moveTo")[0]).toEqual([100, 200]);
    const lines = ops(calls, "lineTo");
    expect(lines[lines.length - 1]).toEqual([1600, 200]);
  });

  it("减少动态效果时完全没有轨迹，即使预设开启", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset(), motionFx: motionFx(), reducedMotion: true });
    r.render(frame());
    calls.length = 0;
    r.render(frame({ nowMs: 50, crosshair: { x: 110, y: 200 } }));
    expect(ops(calls, "stroke")).toHaveLength(4);
  });

  it("dispose 后不再触达画布", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset() });
    r.dispose();
    r.render(frame());
    r.resize(100, 100);
    expect(calls).toEqual([]);
    expect(canvas.width).toBe(0);
  });
});

describe("背景离屏缓存", () => {
  it("没有可缓存背景时仍保持整面清屏", () => {
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset() });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    expect(ops(calls, "clearRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(calls, "drawImage")).toHaveLength(0);
  });

  it("同参数第二次 render 复用缓存，不再重建", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const image = { complete: true, naturalWidth: 10, naturalHeight: 20 } as unknown as HTMLImageElement;
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#123456", brightness: 0.6, image });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    // 首帧烘焙背景色 + 亮度层，主画布只做一次 copy 整面替换。
    expect(ops(doc.calls, "clearRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(doc.calls, "fillRect")).toHaveLength(2);
    expect(ops(calls, "clearRect")).toHaveLength(0);
    expect(ops(calls, "drawImage")).toEqual([[expect.anything(), 0, 0]]);
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 16 }));
    expect(doc.stat.created).toBe(1);
    expect(ops(doc.calls, "fillRect")).toHaveLength(2);
    expect(ops(calls, "drawImage")).toHaveLength(2);
  });

  it("背景参数变化会重建缓存", () => {
    const doc = fakeDocument();
    const { canvas } = fakeCanvas();
    const image = { complete: true, naturalWidth: 10, naturalHeight: 20 } as unknown as HTMLImageElement;
    const options: { crosshair: CrosshairPreset; background: string; image?: HTMLImageElement } = { crosshair: preset(), background: "#123456", image };
    const r = createCanvasRenderer(canvas, options);
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 16 }));
    expect(ops(doc.calls, "fillRect")).toHaveLength(1);
    options.background = "#654321";
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 32 }));
    expect(ops(doc.calls, "fillRect")).toHaveLength(2);
    expect(ops(doc.calls, "fillRect")[1]).toEqual([0, 0, 100, 100]);
  });

  it("resize 使缓存失效并按新像素尺寸重建", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const image = { complete: true, naturalWidth: 10, naturalHeight: 20 } as unknown as HTMLImageElement;
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#123456", image });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    r.resize(200, 120);
    r.render(frame({ canvas: { w: 200, h: 120 }, nowMs: 16 }));
    expect(doc.size).toEqual({ w: 200, h: 120 });
    expect(ops(doc.calls, "fillRect")).toEqual([[0, 0, 100, 100], [0, 0, 200, 120]]);
    expect(ops(calls, "drawImage")).toHaveLength(2);
  });

  it("不透明纯色背景跳过 clearRect，只整面填充一次", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#101929", brightness: 0.7 });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    expect(ops(calls, "clearRect")).toHaveLength(0);
    expect(ops(calls, "fillRect")).toEqual([[0, 0, 100, 100], [0, 0, 100, 100]]);
    expect(ops(calls, "drawImage")).toHaveLength(0);
    expect(ops(doc.calls, "getImageData")).toHaveLength(1);
    // 纯色不走离屏缓存，只多一个 1×1 探测画布。
    expect(ops(doc.calls, "fillRect")).toEqual([[0, 0, 1, 1]]);
  });

  it("半透明背景色仍先整面清屏", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "rgba(0,0,0,0.5)" });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    expect(ops(calls, "clearRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(calls, "fillRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(doc.calls, "getImageData")).toHaveLength(1);
  });

  it("颜色不透明度按字符串缓存，只探测一次", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#101929" });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 16 }));
    expect(ops(doc.calls, "getImageData")).toHaveLength(1);
    expect(ops(calls, "clearRect")).toHaveLength(0);
    expect(ops(calls, "fillRect")).toHaveLength(2);
  });

  it("破图（complete=true 但无自然尺寸）不写入背景缓存，修复后重建", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const img = { complete: true, naturalWidth: 0, naturalHeight: 0 };
    const image = img as unknown as HTMLImageElement;
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#101010", image });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    // 破图不烘焙：不创建离屏画布，也不把非有限坐标交给 drawImage。
    expect(doc.stat.created).toBe(0);
    expect(ops(doc.calls, "drawImage")).toHaveLength(0);
    expect(ops(calls, "clearRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(calls, "fillRect")).toEqual([[0, 0, 100, 100]]);

    img.naturalWidth = 10;
    img.naturalHeight = 20;
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 16 }));
    expect(doc.stat.created).toBe(1);
    expect(ops(doc.calls, "drawImage")).toEqual([[image, 0, -50, 100, 200]]);
  });

  it("背景图未加载完时不烘焙空图，退回旧路径并下次重试", () => {
    const doc = fakeDocument();
    const { canvas, calls } = fakeCanvas();
    const img = { complete: false, naturalWidth: 0, naturalHeight: 0 };
    const image = img as unknown as HTMLImageElement; // 测试桩：只需 drawImage 读取的字段
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#101010", image });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    expect(doc.stat.created).toBe(0);
    expect(ops(doc.calls, "fillRect")).toHaveLength(0);
    // 回退路径：先清屏，再逐层画背景色。
    expect(ops(calls, "clearRect")).toEqual([[0, 0, 100, 100]]);
    expect(ops(calls, "fillRect")).toEqual([[0, 0, 100, 100]]);

    img.complete = true;
    img.naturalWidth = 10;
    img.naturalHeight = 20;
    r.render(frame({ canvas: { w: 100, h: 100 }, nowMs: 16 }));
    expect(ops(doc.calls, "fillRect")).toHaveLength(1);
    // cover：k = max(100/10, 100/20) = 10 → 100×200，垂直居中偏移 -50。
    expect(ops(doc.calls, "drawImage")).toEqual([[image, 0, -50, 100, 200]]);
    // 首帧回退路径仍会 drawImage(未完成图)，随后缓存命中改为一次 copy。
    expect(ops(calls, "drawImage").at(-1)).toEqual([expect.anything(), 0, 0]);
  });
});

describe("破图背景", () => {
  it("complete 但无自然尺寸时不绘制背景图，且仍画背景色与亮度", () => {
    const { canvas, calls } = fakeCanvas();
    const image = { complete: true, naturalWidth: 0, naturalHeight: 0 } as unknown as HTMLImageElement;
    const r = createCanvasRenderer(canvas, { crosshair: preset(), background: "#101010", brightness: 0.8, image });
    r.resize(100, 100);
    r.render(frame({ canvas: { w: 100, h: 100 } }));
    expect(ops(calls, "drawImage")).toHaveLength(0);
    expect(ops(calls, "fillRect")).toHaveLength(2);
  });
});
