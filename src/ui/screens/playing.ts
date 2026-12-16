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
  /** 音频未解锁时给用户明确的静音原因。 */
  audioNotice?: string;
  /** 脚本初始化或运行错误（可见提示，不中断训练）。 */
  scriptNotice?: string | null;
}

const pct = (value: number): string => {
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

/**
 * 训练态：Canvas 承载场景（目标/准星），HUD 用 DOM 叠在上层。
 * HUD 节点带 data-hud，main 每帧只改文本，不重建 DOM（否则 canvas 会被替换）。
 */
export function playingScreen(m: PlayingModel): VNode {
  return h(
    "section",
    { class: "screen screen--playing", "data-screen": "playing" },
    h("canvas", { class: "play-canvas", "aria-hidden": "true" }),
    h(
      "div",
      { class: "hud" },
      h(
        "div",
        { class: "hud__left" },
        h("p", { class: "hud__primary", "data-hud": "hits" }, `命中 ${m.hits}`),
        h("p", { class: "hud__secondary", "data-hud": "clicks" }, `点击 ${m.clicks}`),
      ),
      h("p", { class: "hud__timer", "data-hud": "timer", "aria-label": "剩余时间" }, m.timeLabel),
      h(
        "p",
        { class: "hud__primary hud__right", "data-hud": "accuracy" },
        `准确率 ${pct(m.accuracy)}`,
      ),
    ),
    h(
      "div",
      { class: "countdown", "data-hud": "countdown", "aria-live": "polite" },
      m.countdown == null ? "" : String(m.countdown),
    ),
    h(
      "footer",
      { class: "playfield__foot" },
      h("span", { class: "note" }, "点击画面锁定指针"),
      h("span", { class: "note", "data-hud": "audio", "aria-live": "polite" }, m.audioNotice ?? ""),
      m.scriptNotice
        ? h("span", { class: "note", role: "status", "data-hud": "script-error" }, m.scriptNotice)
        : h("span", { class: "note", hidden: true, "data-hud": "script-error" }),
      h("span", { class: "note" }, "Esc 暂停"),
    ),
  );
}
