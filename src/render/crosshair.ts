import type { CrosshairPreset, LineGroup } from "../model/types";

/** 一段准星线，坐标均为画布 CSS px（原点左上）。 */
export interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  widthPx: number;
  opacity: number;
  color: string;
}

/** 描边与本体分开，保证绘制顺序（先描边后本体）。 */
export interface CrosshairGeometry {
  outline: Segment[];
  body: Segment[];
  dot: { x: number; y: number; sizePx: number; opacity: number } | null;
}

interface Point {
  x: number;
  y: number;
}

/** 单位方向：4=上右下左，2=左右，1=上。 */
const DIRECTIONS: Record<LineGroup["segments"], readonly Point[]> = {
  4: [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ],
  2: [
    { x: -1, y: 0 },
    { x: 1, y: 0 },
  ],
  1: [{ x: 0, y: -1 }],
};

/**
 * 把预设转成可直接绘制的线段。
 * 描边由本体线宽 + 两侧描边厚度组成，因此永远比本体更宽，不会被本体盖住。
 * spreadPx 只推内线（外线是固定参考框），且不修改预设本身。
 */
export function buildCrosshair(
  preset: CrosshairPreset,
  center: { x: number; y: number },
  spreadPx = 0,
  viewportH = 1080,
): CrosshairGeometry {
  const k = preset.scaleWithResolution ? viewportH / 1080 : 1;
  const outline: Segment[] = [];
  const body: Segment[] = [];

  const addGroup = (group: LineGroup, spread: number): void => {
    if (!group.visible) return;
    const rad = (group.rotationDeg * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    // 内线才叠加 spread；外线传 0 保持固定。
    const startOffset = (group.offsetPx + spread) * k;
    const endOffset = startOffset + group.lengthPx * k;
    for (const dir of DIRECTIONS[group.segments]) {
      const dx = dir.x * cos - dir.y * sin;
      const dy = dir.x * sin + dir.y * cos;
      body.push({
        x1: center.x + dx * startOffset,
        y1: center.y + dy * startOffset,
        x2: center.x + dx * endOffset,
        y2: center.y + dy * endOffset,
        widthPx: group.thicknessPx * k,
        opacity: group.opacity,
        color: preset.color,
      });
      if (preset.outline.enabled) {
        outline.push({
          x1: center.x + dx * startOffset,
          y1: center.y + dy * startOffset,
          x2: center.x + dx * endOffset,
          y2: center.y + dy * endOffset,
          widthPx: (group.thicknessPx + preset.outline.thicknessPx * 2) * k,
          opacity: preset.outline.opacity,
          color: preset.color,
        });
      }
    }
  };

  addGroup(preset.inner, spreadPx);
  addGroup(preset.outer, 0);

  const dot = preset.dot.visible
    ? { x: center.x, y: center.y, sizePx: preset.dot.thicknessPx * k, opacity: preset.dot.opacity }
    : null;

  return { outline, body, dot };
}
