import type { VNode } from "../../model/types";
import { h } from "../dom";

export interface HomeLastParams {
  durationSec: number;
  radiusPx: number;
  areaWPct: number;
  areaHPct: number;
  refreshDelayMs: number;
}

export interface HomeRun {
  startedAtLabel: string;
  accuracy: number | null;
  rtAvg: number | null;
}

export interface HomeModel {
  last: HomeLastParams | null;
  recent: HomeRun[];
  storedRounds?: number;
}

const pct = (value: number | null): string => {
  if (value === null) return "—";
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

const ms = (value: number | null): string => (value == null ? "—" : `${Math.round(value)} ms`);

export function homeScreen(m: HomeModel): VNode {
  const lastText = m.last
    ? `球半径 ${m.last.radiusPx} px · 区域 ${m.last.areaWPct}% × ${m.last.areaHPct}% · 延迟 ${m.last.refreshDelayMs} ms · 时长 ${m.last.durationSec} s`
    : "尚无记录，先完成一局。";

  return h(
    "section",
    { class: "screen screen--home", "data-screen": "home" },
    h(
      "header",
      { class: "shell-header" },
      h("span", { class: "brand" }, "AIM TRAIN"),
      h(
        "nav",
        { class: "shell-nav" },
        h("a", { class: "link", href: "#/stats" }, "统计"),
        h("a", { class: "link", href: "#/settings" }, "设置"),
      ),
    ),
    h(
      "div",
      { class: "home-hero" },
      h("h1", { class: "home-title" }, "点球训练"),
      h("p", { class: "home-subtitle" }, "命中即刷新 · 场上单球 · 60 秒"),
      h(
        "div",
        { class: "home-actions" },
        h("button", { class: "btn btn--primary", type: "button", "data-action": "start" }, "开始训练"),
        h("a", { class: "link", href: "#/setup" }, "调整参数 ›"),
      ),
    ),
    h(
      "div",
      { class: "card home-last" },
      h("p", { class: "card__label" }, "上次参数"),
      h("p", { class: "home-last__value" }, lastText),
    ),
    h(
      "section",
      { class: "home-recent" },
      h("h2", { class: "section-title" }, "最近 3 局"),
      ...(m.recent.length === 0
        ? [h("p", { class: "empty" }, "还没有训练记录，先开始第一局。")]
        : m.recent.slice(0, 3).map((run) =>
            h(
              "div",
              { class: "result-row" },
              h("span", { class: "result-row__time" }, run.startedAtLabel),
              h("span", { class: "result-row__value" }, `准确率 ${pct(run.accuracy)}`),
              h("span", { class: "result-row__value" }, `平均反应 ${ms(run.rtAvg)}`),
            ),
          )),
    ),
    h(
      "footer",
      { class: "screen__foot" },
      m.storedRounds == null ? "成绩仅保存在本机" : `本地已存 ${m.storedRounds} 局`,
    ),
  );
}
