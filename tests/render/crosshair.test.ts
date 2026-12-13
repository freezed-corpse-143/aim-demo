import { describe, expect, it } from "vitest";
import { buildCrosshair, crosshairPreviewStyle } from "../../src/render/crosshair";
import type { CrosshairPreset, LineGroup } from "../../src/model/types";

const S2 = Math.SQRT1_2;

function group(over: Partial<LineGroup> = {}): LineGroup {
  return {
    visible: true,
    segments: 4,
    lengthPx: 10,
    thicknessPx: 2,
    offsetPx: 4,
    opacity: 1,
    rotationDeg: 0,
    ...over,
  };
}

function preset(over: Partial<CrosshairPreset> = {}): CrosshairPreset {
  return {
    schemaVersion: 1,
    id: "test",
    name: "test",
    color: "#00ff00",
    scaleWithResolution: false,
    outline: { enabled: true, thicknessPx: 1, opacity: 0.5 },
    dot: { visible: false, thicknessPx: 3, opacity: 1 },
    inner: group(),
    outer: group({ visible: false }),
    error: {
      movement: { enabled: false, multiplierPxPerPx: 0 },
      firing: { enabled: false, multiplierPxPerPx: 0 },
    },
    ...over,
  };
}

describe("准星预览", () => {
  it("一像素黑点在白底居中放大，隐藏线不占空间", () => {
    const p = preset({
      color: "#000000",
      inner: group({ visible: false, offsetPx: 40, lengthPx: 40 }),
      dot: { visible: true, thicknessPx: 1, opacity: 1 },
    });
    const { background, zoom } = crosshairPreviewStyle(p);
    expect(background).toBe("#FFFFFF");
    expect(buildCrosshair(p, { x: 100, y: 100 }, 0, 1080, zoom).dot?.sizePx).toBeGreaterThanOrEqual(10);
  });

  it("按亮度而非红色通道选底色，大间隙线端不越界", () => {
    const p = preset({ color: "#00FFFF", inner: group({ offsetPx: 40, lengthPx: 40 }) });
    const { background, zoom } = crosshairPreviewStyle(p);
    expect(background).toBe("#000000");
    expect(80 * zoom).toBeLessThan(100);
    expect(crosshairPreviewStyle(preset({ color: "#440000" })).background).toBe("#FFFFFF");
    expect(crosshairPreviewStyle(preset({ color: "#FFFFFF" })).background).toBe("#000000");
  });
});

describe("buildCrosshair 线段方向", () => {
  const center = { x: 50, y: 50 };

  it("segments=4 为上右下左，offset 到 offset+length", () => {
    const { body } = buildCrosshair(preset(), center);
    expect(body).toHaveLength(4);
    const expected = [
      [50, 46, 50, 36],
      [54, 50, 64, 50],
      [50, 54, 50, 64],
      [46, 50, 36, 50],
    ];
    body.forEach((s, i) => {
      expect([s.x1, s.y1, s.x2, s.y2]).toEqual(expected[i]);
    });
  });

  it("segments=2 为左右", () => {
    const { body } = buildCrosshair(preset({ inner: group({ segments: 2 }) }), center);
    expect(body).toHaveLength(2);
    expect([body[0].x1, body[0].y1, body[0].x2, body[0].y2]).toEqual([46, 50, 36, 50]);
    expect([body[1].x1, body[1].y1, body[1].x2, body[1].y2]).toEqual([54, 50, 64, 50]);
  });

  it("segments=1 只为上方", () => {
    const { body } = buildCrosshair(preset({ inner: group({ segments: 1 }) }), center);
    expect(body).toHaveLength(1);
    expect([body[0].x1, body[0].y1, body[0].x2, body[0].y2]).toEqual([50, 46, 50, 36]);
  });

  it("rotationDeg=45 时整组绕中心旋转 45°", () => {
    const { body } = buildCrosshair(
      preset({ inner: group({ segments: 1, rotationDeg: 45 }) }),
      { x: 0, y: 0 },
    );
    expect(body).toHaveLength(1);
    const s = body[0];
    expect(s.x1).toBeCloseTo(4 * S2, 10);
    expect(s.y1).toBeCloseTo(-4 * S2, 10);
    expect(s.x2).toBeCloseTo(14 * S2, 10);
    expect(s.y2).toBeCloseTo(-14 * S2, 10);
  });

  it("segments=2 旋转 45° 后成为两条对角线", () => {
    const { body } = buildCrosshair(
      preset({ inner: group({ segments: 2, rotationDeg: 45 }) }),
      { x: 0, y: 0 },
    );
    expect(body).toHaveLength(2);
    expect(body[0].x1).toBeCloseTo(-4 * S2, 10);
    expect(body[0].y1).toBeCloseTo(-4 * S2, 10);
    expect(body[1].x1).toBeCloseTo(4 * S2, 10);
    expect(body[1].y1).toBeCloseTo(4 * S2, 10);
  });
});

describe("buildCrosshair 张开", () => {
  const center = { x: 0, y: 0 };

  it("内线起点 = offset+spread，终点再加 length", () => {
    const { body } = buildCrosshair(preset(), center, 6);
    const up = body[0];
    expect([up.y1, up.y2]).toEqual([-10, -20]);
  });

  it("spread 不影响外线", () => {
    const p = preset({ inner: group({ visible: false }), outer: group({ lengthPx: 4, offsetPx: 2 }) });
    const a = buildCrosshair(p, center, 0).body;
    const b = buildCrosshair(p, center, 30).body;
    expect(a).toEqual(b);
    expect(a[0].y1).toBe(-2);
    expect(a[0].y2).toBe(-6);
  });
});

describe("buildCrosshair 分辨率缩放", () => {
  it("1080p 基准、2160p 双倍尺寸；关闭缩放时尺寸不变", () => {
    const dynamic = preset({
      scaleWithResolution: true,
      dot: { visible: true, thicknessPx: 3, opacity: 1 },
    });
    const base = buildCrosshair(dynamic, { x: 0, y: 0 }, 2, 1080);
    const doubled = buildCrosshair(dynamic, { x: 0, y: 0 }, 2, 2160);
    expect(doubled.body[0].y1).toBe(base.body[0].y1 * 2);
    expect(doubled.body[0].y2).toBe(base.body[0].y2 * 2);
    expect(doubled.body[0].widthPx).toBe(base.body[0].widthPx * 2);
    expect(doubled.outline[0].widthPx).toBe(base.outline[0].widthPx * 2);
    expect(doubled.dot?.sizePx).toBe(base.dot!.sizePx * 2);

    const fixed = preset({ scaleWithResolution: false });
    expect(buildCrosshair(fixed, { x: 0, y: 0 }, 2, 1080))
      .toEqual(buildCrosshair(fixed, { x: 0, y: 0 }, 2, 2160));
  });
});

describe("buildCrosshair 描边与点", () => {
  it("描边数组独立，宽度大于本体，颜色原样传递", () => {
    const color = "rgba(12, 34, 56, 0.78)";
    const geo = buildCrosshair(preset({ color }), { x: 10, y: 20 });
    expect(geo.body).toHaveLength(4);
    expect(geo.outline).toHaveLength(4);
    geo.outline.forEach((s, i) => {
      // 规范要求“描边比本体宽”，不钉死具体公式。
      expect(s.widthPx).toBeGreaterThan(geo.body[i].widthPx);
      expect(s.opacity).toBe(0.5);
      expect(s.color).toBe(color);
      expect([s.x1, s.y1, s.x2, s.y2]).toEqual([
        geo.body[i].x1,
        geo.body[i].y1,
        geo.body[i].x2,
        geo.body[i].y2,
      ]);
    });
    for (const s of geo.body) expect(s.color).toBe(color);
  });

  it("outline.enabled=false 时不产生描边段", () => {
    const geo = buildCrosshair(preset({ outline: { enabled: false, thicknessPx: 1, opacity: 1 } }), {
      x: 0,
      y: 0,
    });
    expect(geo.outline).toEqual([]);
    expect(geo.body).toHaveLength(4);
  });

  it("dot 隐藏时为 null，可见时按中心与厚度生成", () => {
    expect(buildCrosshair(preset(), { x: 0, y: 0 }).dot).toBeNull();
    const geo = buildCrosshair(
      preset({ dot: { visible: true, thicknessPx: 5, opacity: 0.75 } }),
      { x: 12, y: 34 },
    );
    expect(geo.dot).toEqual({ x: 12, y: 34, sizePx: 5, opacity: 0.75 });
  });
});
