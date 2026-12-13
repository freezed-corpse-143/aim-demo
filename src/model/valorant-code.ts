import type { CrosshairPreset } from "./types";
import { validateCrosshair } from "./validate";

// VALORANT palette indices 0–7, in export-code order.
const COLORS = ["#FFFFFF", "#00FF00", "#7FFF00", "#DFFF00", "#FFFF00", "#00FFFF", "#FF00FF", "#FF0000"];

function number(value: string, min: number, max: number, key: string): number {
  if (!/^[0-9]+(?:\.[0-9]+)?$/.test(value)) throw new Error(`主准星参数 ${key} 格式错误`);
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`主准星参数 ${key} 超出范围`);
  return n;
}

function flag(value: string, key: string): boolean {
  if (value !== "0" && value !== "1") throw new Error(`主准星参数 ${key} 必须为 0 或 1`);
  return value === "1";
}

/** 导入编码中的主准星；省略的字段采用 VALORANT 主准星默认值。 */
export function parseValorantPrimary(code: string, base: CrosshairPreset): CrosshairPreset {
  if (typeof code !== "string" || code.length > 4096) throw new Error("主准星编码过长或格式错误");
  const atoms = code.trim().split(";");
  if (atoms[atoms.length - 1] === "") atoms.pop();
  if (atoms[0] !== "0" || atoms.some((atom) => atom === "")) throw new Error("主准星编码格式错误");

  const result: CrosshairPreset = {
    ...base,
    id: "ch_valorant_primary",
    name: "VALORANT · 主准星",
    color: "#FFFFFF",
    outline: { enabled: true, thicknessPx: 1, opacity: 0.5 },
    dot: { visible: false, thicknessPx: 2, opacity: 1 },
    inner: { visible: true, segments: 4, lengthPx: 6, thicknessPx: 2, offsetPx: 3, opacity: 0.8, rotationDeg: 0 },
    outer: { visible: true, segments: 4, lengthPx: 2, thicknessPx: 2, offsetPx: 10, opacity: 0.35, rotationDeg: 0 },
    error: {
      movement: { enabled: false, multiplierPxPerPx: 1 },
      firing: { enabled: false, multiplierPxPerPx: 1 },
    },
  };
  delete result.sprite;

  let section = "";
  let hasPrimary = false;
  let primaryCount = 0;
  let colorIndex: number | undefined;
  let customColor: string | undefined;
  const verticals: [number | undefined, number | undefined] = [undefined, undefined];
  const zeroThickness = [false, false];
  const seen = new Set<string>();

  for (let i = 1; i < atoms.length;) {
    const key = atoms[i++];
    if (key === "P" || key === "A" || key === "S") {
      if (key === "P") {
        if (hasPrimary) throw new Error("主准星编码包含重复的主准星段");
        hasPrimary = true;
      }
      section = key;
      continue;
    }
    const value = atoms[i++];
    if (value === undefined || value === "P" || value === "A" || value === "S" ||
        !/^[A-Za-z0-9]+$/.test(key) ||
        (section === "P" && !/^[A-Za-z0-9.]+$/.test(value))) {
      throw new Error("主准星编码参数对格式错误");
    }
    if (section !== "P") continue;
    primaryCount++;
    if (seen.has(key)) throw new Error(`主准星参数 ${key} 重复`);
    seen.add(key);

    switch (key) {
      case "c": colorIndex = number(value, 0, 8, key); if (!Number.isInteger(colorIndex)) throw new Error("主准星颜色编号无效"); break;
      case "u":
        if (!/^[0-9a-fA-F]{6}(?:[fF]{2})?$/.test(value)) throw new Error("主准星自定义颜色必须是不透明的六位十六进制颜色");
        customColor = `#${value.slice(0, 6).toUpperCase()}`;
        break;
      // 独立的 b 不控制内外线；两组可见性分别由 0b、1b 决定。
      case "b": flag(value, key); break;
      case "h": result.outline.enabled = flag(value, key); break;
      case "t": result.outline.thicknessPx = number(value, 0, 10, key); break;
      case "o": result.outline.opacity = number(value, 0, 1, key); break;
      case "d": result.dot.visible = flag(value, key); break;
      case "z": result.dot.thicknessPx = number(value, 1, 10, key); break;
      case "a": result.dot.opacity = number(value, 0, 1, key); break;
      case "m": case "f": case "s":
        if (flag(value, key)) throw new Error(`主准星不支持启用参数 ${key}`);
        break;
      default: {
        if (!/^[01][balvtomsfe]$/.test(key)) throw new Error(`主准星不支持参数 ${key}`);
        const outer = key[0] === "1";
        const group = outer ? result.outer : result.inner;
        const index = outer ? 1 : 0;
        switch (key[1]) {
          case "b": group.visible = flag(value, key); break;
          case "a": group.opacity = number(value, 0, 1, key); break;
          case "l": group.lengthPx = number(value, 1, 40, key); break;
          case "v": verticals[index] = number(value, 1, 40, key); break;
          case "t": {
            const thickness = number(value, 0, 10, key);
            zeroThickness[index] = thickness === 0;
            if (thickness > 0) group.thicknessPx = thickness;
            break;
          }
          case "o": group.offsetPx = number(value, 0, 40, key); break;
          case "m": case "f": {
            const enabled = flag(value, key);
            if (outer && enabled) throw new Error(`主准星不支持外线误差参数 ${key}`);
            if (!outer) result.error[key[1] === "m" ? "movement" : "firing"].enabled = enabled;
            break;
          }
          case "s": case "e": {
            const multiplier = number(value, 0, 10, key);
            if (!outer) result.error[key[1] === "s" ? "movement" : "firing"].multiplierPxPerPx = multiplier;
            break;
          }
        }
      }
    }
  }

  if (!hasPrimary || primaryCount === 0) throw new Error("编码中缺少主准星参数");
  if (zeroThickness[0]) result.inner.visible = false;
  if (zeroThickness[1]) result.outer.visible = false;
  if (colorIndex === 8 && !customColor) throw new Error("主准星缺少自定义颜色参数 u");
  result.color = colorIndex === undefined || colorIndex === 8
    ? (customColor ?? result.color)
    : COLORS[colorIndex]!;
  if (result.inner.visible && verticals[0] !== undefined && verticals[0] !== result.inner.lengthPx ||
      result.outer.visible && verticals[1] !== undefined && verticals[1] !== result.outer.lengthPx) {
    throw new Error("主准星横向与纵向线条长度不同，无法导入");
  }
  const issue = validateCrosshair(result)[0];
  if (issue) throw new Error(`主准星参数无法表示：${issue.message}`);
  return result;
}
