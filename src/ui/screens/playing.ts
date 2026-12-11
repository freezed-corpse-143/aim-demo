import type { VNode } from "../../model/types";
import { h } from "../dom";

export interface PlayingModel {
  hits: number;
  clicks: number;
  accuracy: number;
  /** 例如 "00:37" */
  timeLabel: string;
  /** 3-2-1 倒数；null 表示已开始计时 */
  countdown: number | null;
}

const pct = (value: number): string => {
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

export function playingScreen(m: PlayingModel): VNode {
  return h(
    "section",
    { class: "screen screen--playing", "data-screen": "playing" },
    h(
      "div",
      { class: "hud" },
      h(
        "div",
        { class: "hud__left" },
        h("p", { class: "hud__primary" }, `命中 ${m.hits}`),
        h("p", { class: "hud__secondary" }, `点击 ${m.clicks}`),
      ),
      h("p", { class: "hud__timer", "aria-label": "剩余时间" }, m.timeLabel),
      h("p", { class: "hud__primary hud__right" }, `准确率 ${pct(m.accuracy)}`),
    ),
    h(
      "div",
      { class: "playfield" },
      h("div", { class: "target-ball", "aria-hidden": "true" }),
      h(
        "div",
        { class: "crosshair", "aria-hidden": "true" },
        h("span", { class: "crosshair__bar crosshair__bar--l" }),
        h("span", { class: "crosshair__bar crosshair__bar--r" }),
        h("span", { class: "crosshair__bar crosshair__bar--t" }),
        h("span", { class: "crosshair__bar crosshair__bar--b" }),
        h("span", { class: "crosshair__dot" }),
      ),
      ...(m.countdown == null
        ? []
        : [h("div", { class: "countdown", "aria-live": "polite" }, String(m.countdown))]),
    ),
    h(
      "footer",
      { class: "playfield__foot" },
      h("span", { class: "note" }, "指针已锁定"),
      h("span", { class: "note" }, "Esc 暂停"),
    ),
  );
}
