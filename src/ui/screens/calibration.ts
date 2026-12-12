import type { VNode } from "../../model/types";
import { h } from "../dom";

export interface CalibrationResultView {
  pxPer360: number;
  cmPer360: number | null;
  spreadPct: number;
}

export interface CalibrationModel {
  capturing: boolean;
  samples: number;
  target: number;
  /** 本次划动的累计位移（可为负）。 */
  currentPx: number;
  result: CalibrationResultView | null;
  needsRetry: boolean;
  message: string | null;
  dpi: number;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;

/**
 * 360° 校准页：指针锁定 -> 水平划 360° -> 空格结束 -> 三次取均值。
 * 所有动态数字都带 data-hud，供 main 在不重建 DOM 的情况下更新。
 */
export function calibrationScreen(m: CalibrationModel): VNode {
  const done = m.samples >= m.target;
  const message =
    m.message ??
    (m.capturing
      ? "捕捉中：水平划动约 360° 后按空格结束"
      : done
        ? "三次完成，可保存或重测"
        : "点击「开始本次」，指针锁定后水平划动 360°");

  return h(
    "section",
    { class: "screen screen--calibration", "data-screen": "calibration" },
    h(
      "header",
      { class: "screen__head" },
      h("h1", { class: "screen__title" }, "360° 校准"),
      h(
        "p",
        { class: "screen__subtitle" },
        "用你平时的灵敏度,把准星水平转过一整圈(360°)。重复三次取均值;偏差 > 5% 会提示重测。",
      ),
    ),
    h(
      "div",
      { class: "calibration-pad", "data-hook": "cal-pad" },
      h("p", { class: "calibration-pad__state", "data-hud": "cal-state" }, message),
      h("p", { class: "calibration-pad__current", "data-hud": "cal-current" }, `本次位移 ${Math.round(m.currentPx)} px`),
      h("p", { class: "calibration-pad__samples", "data-hud": "cal-samples" }, `已完成 ${m.samples} / ${m.target}`),
    ),
    ...(m.result
      ? [
          h(
          "div",
          { class: "stat-grid" },
          h(
            "div",
            { class: "stat" },
            h("span", { class: "stat__label" }, "px / 360°"),
            h("span", { class: "stat__value" }, String(Math.round(m.result.pxPer360))),
          ),
          h(
            "div",
            { class: "stat" },
            h("span", { class: "stat__label" }, "cm / 360°（估算）"),
            h(
              "span",
              { class: "stat__value" },
              m.result.cmPer360 == null ? "—" : `${round1(m.result.cmPer360)} cm`,
            ),
          ),
          h(
            "div",
            { class: "stat" },
            h("span", { class: "stat__label" }, "偏差"),
            h("span", { class: "stat__value" }, `${round1(m.result.spreadPct)}%`),
          ),
        ),
        ]
      : []),
    ...(m.needsRetry
      ? [
          h(
            "p",
            { class: "calibration-warning" },
            `三次划动偏差 ${round1(m.result?.spreadPct ?? 0)}%，超过 5%：建议点「重测」再保存。`,
          ),
        ]
      : []),
    h(
      "div",
      { class: "calibration-actions" },
      h(
        "button",
        {
          class: "btn btn--primary",
          type: "button",
          "data-action": "cal-swipe",
          disabled: m.capturing || done,
        },
        m.capturing ? "捕捉中…" : done ? "已完成三次" : `开始第 ${m.samples + 1} 次`,
      ),
      h("button", { class: "btn", type: "button", "data-action": "cal-reset" }, "重测"),
      h(
        "button",
        {
          class: "btn",
          type: "button",
          "data-action": "cal-save",
          disabled: m.result === null,
        },
        "保存校准",
      ),
      h("button", { class: "btn btn--ghost", type: "button", "data-action": "cal-cancel" }, "取消"),
    ),
    h("p", { class: "note" }, `当前 DPI 元数据：${m.dpi}（浏览器读不到真实 counts，cm/360° 仅为估算）`),
  );
}
