import { afterEach, describe, expect, it } from "vitest";
import { computeSurface, createCanvasRenderer } from "../../src/render/canvas";
import type { CrosshairPreset, RenderFrame } from "../../src/model/types";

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
  const ctx = {
    globalAlpha: 1,
    strokeStyle: "",
    fillStyle: "",
    lineWidth: 1,
    setTransform: record("setTransform"),
    clearRect: record("clearRect"),
    fillRect: record("fillRect"),
    beginPath: record("beginPath"),
    arc: record("arc"),
    fill: record("fill"),
    moveTo: record("moveTo"),
    lineTo: record("lineTo"),
    stroke: record("stroke"),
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

afterEach(() => {
  Reflect.deleteProperty(globalThis, "devicePixelRatio");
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
