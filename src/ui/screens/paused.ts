import type { VNode } from "../../model/types";
import { h } from "../dom";

export interface PausedModel {
  /** 例如 "00:37" */
  timeLabel: string;
  hits: number;
  clicks: number;
  /** 暂停原因（如指针锁定失败）；空值不渲染，避免空行挤占按钮。 */
  notice?: string | null;
}

export function pausedScreen(m: PausedModel): VNode {
  return h(
    "section",
    { class: "screen screen--paused", "data-screen": "paused" },
    h("div", { class: "scrim", "aria-hidden": "true" }),
    h(
      "div",
      { class: "card pause-card", role: "dialog", "aria-modal": "true", "aria-label": "已暂停" },
      h("h1", { class: "screen__title" }, "已暂停"),
      ...(m.notice
        ? [h("p", { class: "note pause-card__notice", role: "status" }, m.notice)]
        : []),
      h(
        "p",
        { class: "note" },
        `计时已冻结：${m.timeLabel} · 命中 ${m.hits} · 点击 ${m.clicks}`,
      ),
      h(
        "button",
        { class: "btn btn--primary", type: "button", "data-action": "resume" },
        "继续",
      ),
      h("button", { class: "btn", type: "button", "data-action": "restart" }, "重开本局"),
      h("button", { class: "btn", type: "button", "data-action": "setup" }, "调整参数"),
      h("button", { class: "btn btn--ghost", type: "button", "data-action": "quit" }, "退出本局"),
      h("p", { class: "note" }, "退出将作废本局，不写入历史"),
    ),
  );
}
