import { describe, expect, it } from "vitest";
import type { CrosshairPreset } from "../../src/model/types";
import { validateCrosshair } from "../../src/model/validate";
import { parseValorantPrimary } from "../../src/model/valorant-code";
import { buildCrosshair } from "../../src/render/crosshair";

const base: CrosshairPreset = {
  schemaVersion: 1,
  id: "original",
  name: "原准星",
  color: "#22d3ee",
  scaleWithResolution: true,
  outline: { enabled: true, thicknessPx: 1, opacity: 0.9 },
  dot: { visible: true, thicknessPx: 2, opacity: 1 },
  inner: { visible: true, segments: 4, lengthPx: 6, thicknessPx: 2, offsetPx: 4, opacity: 1, rotationDeg: 0 },
  outer: { visible: true, segments: 4, lengthPx: 4, thicknessPx: 2, offsetPx: 12, opacity: 0.8, rotationDeg: 0 },
  error: {
    movement: { enabled: false, multiplierPxPerPx: 0 },
    firing: { enabled: false, multiplierPxPerPx: 0 },
  },
};

describe("parseValorantPrimary", () => {
  it("导入仅由四条黑色外线组成的十字，不把 b 当成内线开关", () => {
    const code = "0;s;1;P;c;8;u;000000FF;h;0;b;1;f;0;0b;0;1t;3;1l;4;1o;2;1a;1;1m;0;1f;0;S;d;0";
    const preset = parseValorantPrimary(code, base);
    expect(preset.inner.visible).toBe(false);
    expect(preset.outer).toMatchObject({ visible: true, thicknessPx: 3, lengthPx: 4, offsetPx: 2, opacity: 1 });
    const geometry = buildCrosshair(preset, { x: 0, y: 0 });
    expect(geometry.dot).toBeNull();
    expect(geometry.outline).toEqual([]);
    expect(geometry.body).toHaveLength(4);
    for (const line of geometry.body) {
      expect(line).toMatchObject({ color: "#000000", widthPx: 3, opacity: 1 });
      expect(Math.hypot(line.x1, line.y1)).toBeCloseTo(2);
      expect(Math.hypot(line.x2, line.y2)).toBeCloseTo(6);
    }
  });

  it("导入常见主准星并采用主准星默认值，且不修改基础对象", () => {
    const snapshot = structuredClone(base);
    const result = parseValorantPrimary("0;P;c;5;h;0;d;0;0b;1;0t;1;0l;4;0o;2;0f;0;1b;0", base);
    expect(result).toMatchObject({
      id: "ch_valorant_primary",
      name: "VALORANT · 主准星",
      color: "#00FFFF",
      scaleWithResolution: true,
      outline: { enabled: false, thicknessPx: 1, opacity: 0.5 },
      dot: { visible: false, thicknessPx: 2, opacity: 1 },
      inner: { visible: true, segments: 4, lengthPx: 4, thicknessPx: 1, offsetPx: 2, opacity: 0.8, rotationDeg: 0 },
      outer: { visible: false, lengthPx: 2, thicknessPx: 2, offsetPx: 10 },
      error: { firing: { enabled: false, multiplierPxPerPx: 1 } },
    });
    expect(validateCrosshair(result)).toEqual([]);
    expect(base).toEqual(snapshot);
    expect(result.inner).not.toBe(base.inner);
    expect(result.error.movement).not.toBe(base.error.movement);
  });

  it("导入自定义颜色、描边、中心点、内外线与内线误差参数", () => {
    const result = parseValorantPrimary(
      "0;P;c;8;u;Ab09eF;h;1;t;3;o;0.25;d;1;z;4;a;0.4;0b;0;0a;0.5;0l;8;0v;8;0t;3;0o;5;0m;1;0s;2;0f;1;0e;3;1b;1;1a;0.6;1l;7;1v;7;1t;2;1o;9;1m;0;1f;0",
      base,
    );
    expect(result.color).toBe("#AB09EF");
    expect(result.outline).toEqual({ enabled: true, thicknessPx: 3, opacity: 0.25 });
    expect(result.dot).toEqual({ visible: true, thicknessPx: 4, opacity: 0.4 });
    expect(result.inner).toMatchObject({ visible: false, lengthPx: 8, thicknessPx: 3, offsetPx: 5, opacity: 0.5 });
    expect(result.outer).toMatchObject({ visible: true, lengthPx: 7, thicknessPx: 2, offsetPx: 9, opacity: 0.6 });
    expect(result.error).toEqual({
      movement: { enabled: true, multiplierPxPerPx: 2 },
      firing: { enabled: true, multiplierPxPerPx: 3 },
    });
    expect(validateCrosshair(result)).toEqual([]);
  });

  it("省略主准星字段时使用游戏默认值，而不是训练器的青色默认准星", () => {
    const result = parseValorantPrimary("0;P;0l;4", base);
    expect(result.color).toBe("#FFFFFF");
    expect(result.dot.visible).toBe(false);
    expect(result.outline.opacity).toBe(0.5);
    expect(result.inner).toMatchObject({ lengthPx: 4, thicknessPx: 2, offsetPx: 3, opacity: 0.8 });
  });

  it("允许常见调色板、8 位不透明自定义色及尾分号", () => {
    expect(parseValorantPrimary("0;P;c;2;", base).color).toBe("#7FFF00");
    expect(parseValorantPrimary("0;P;c;8;u;123abcFF", base).color).toBe("#123ABC");
    expect(parseValorantPrimary("0;P;u;123abcFF", base).color).toBe("#123ABC");
    expect(parseValorantPrimary("0;P;c;2;u;123abcFF", base).color).toBe("#7FFF00");
  });

  it("导入实测黑色中心点代码：零宽线隐藏，横纵长度不影响可见中心点", () => {
    const code = "0;p;0;P;u;000000FF;o;1;d;1;z;1;f;0;s;0;0t;0;0l;4;0v;2;0o;0;0a;1;0f;0;1b;0";
    const imported = parseValorantPrimary(code, base);
    expect(imported.color).toBe("#000000");
    expect(imported.dot).toMatchObject({ visible: true, thicknessPx: 1 });
    expect(imported.inner.visible).toBe(false);
    expect(imported.outer.visible).toBe(false);
    const geometry = buildCrosshair(imported, { x: 70, y: 70 }, 0, 1080);
    expect(geometry.body).toEqual([]);
    expect(geometry.dot).toMatchObject({ x: 70, y: 70, sizePx: 1 });
  });

  it("跳过一般参数和格式正确的 ADS/狙击镜段，但仍能读取后续主段", () => {
    const result = parseValorantPrimary('0;s;1;NAME;"带空格的名称";A;x;Foobar;0l;99;S;d;1;P;0l;5', base);
    expect(result.inner.lengthPx).toBe(5);
    expect(result.outer.lengthPx).toBe(2);
  });

  it.each([
    "", "1;P;c;5", "0", "0;P", "0;P;c", "0;P;c;;0l;4", "0;P;c;5;;0l;4",
    "0;P;c;5;0l", "0;P;c;P;0l;4", "0;P;0l;1;0l;2", "0;P;c;5;;",
    `0;P;c;5;A;x;${"a".repeat(4096)}`,
  ])("拒绝格式错误或超长的编码 %s", (code) => {
    expect(() => parseValorantPrimary(code, base)).toThrow(Error);
  });

  it.each([
    "q;1", "c;9", "c;8", "c;8;u;12345G", "c;8;u;11223380",
    "h;2", "b;2", "0b;2", "0a;1.1", "0l;0", "0l;41", "0t;-1", "0o;41",
    "0v;3;0l;4", "0l;4;0v;3", "1l;5;1v;4", "0g;1", "1g;1",
    "1m;1", "1f;1", "m;1", "f;1", "0s;11", "0e;NaN",
  ])("拒绝不支持或不可表示的主准星参数 %s", (payload) => {
    expect(() => parseValorantPrimary(`0;P;${payload}`, base)).toThrow(Error);
  });

  it("输出越界时拒绝而不是截断，错误提示为中文", () => {
    expect(() => parseValorantPrimary("0;P;0l;40.5", base)).toThrow(/主准星|参数|长度/);
  });
});
