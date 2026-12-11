import type { VNode } from "../../model/types";
import { h } from "../dom";

export type StatsRange = "all" | "7d" | "30d";

export interface StatsRoundRow {
  startedAtLabel: string;
  /** 模式名，缺省显示「点小球」 */
  modeLabel?: string;
  durationSec: number;
  radiusPx: number;
  hits: number;
  clicks: number;
  accuracy: number;
  rtAvg: number | null;
  /** 相对上局的准确率变化，单位百分点；null 显示 — */
  deltaPct?: number | null;
}

export interface StatsModel {
  range: StatsRange;
  rounds: StatsRoundRow[];
  totalRounds?: number;
  earliestLabel?: string;
}

const FILTERS = [
  { id: "all", label: "全部" },
  { id: "7d", label: "7 天" },
  { id: "30d", label: "30 天" },
] as const;

const pct = (value: number): string => {
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

const ms = (value: number | null): string => (value == null ? "—" : `${Math.round(value)} ms`);

const delta = (value: number | null | undefined): string => {
  if (value == null) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
};

export function statsScreen(m: StatsModel): VNode {
  const hasRounds = m.rounds.length > 0;
  const columns = ["时间", "模式", "时长", "半径", "命中", "点击", "准确率", "平均反应", "较上局"];

  return h(
    "section",
    { class: "screen screen--stats", "data-screen": "stats" },
    h(
      "header",
      { class: "screen__head screen__head--row" },
      h("h1", { class: "screen__title" }, "统计"),
      h(
        "div",
        { class: "chips" },
        ...FILTERS.map((filter) =>
          h(
            "button",
            {
              class: filter.id === m.range ? "chip chip--active" : "chip",
              type: "button",
              "data-action": `filter-${filter.id}`,
              "aria-pressed": filter.id === m.range ? "true" : "false",
            },
            filter.label,
          ),
        ),
      ),
    ),
    ...(hasRounds
      ? [
          h(
            "div",
            { class: "card stats-chart" },
            h("p", { class: "card__label" }, "准确率（%）与平均反应时间（ms）"),
            h("div", { class: "chart-placeholder" }, "趋势图占位"),
            h(
              "div",
              { class: "legend" },
              h("span", { class: "legend__item" }, "准确率"),
              h("span", { class: "legend__item" }, "平均反应"),
            ),
          ),
          h(
            "table",
            { class: "stats-table" },
            h(
              "thead",
              undefined,
              h(
                "tr",
                undefined,
                ...columns.map((column) => h("th", undefined, column)),
              ),
            ),
            h(
              "tbody",
              undefined,
              ...m.rounds.map((round) =>
                h(
                  "tr",
                  undefined,
                  h("td", undefined, round.startedAtLabel),
                  h("td", undefined, round.modeLabel ?? "点小球"),
                  h("td", undefined, `${round.durationSec} s`),
                  h("td", undefined, `${round.radiusPx} px`),
                  h("td", undefined, String(round.hits)),
                  h("td", undefined, String(round.clicks)),
                  h("td", undefined, pct(round.accuracy)),
                  h("td", undefined, ms(round.rtAvg)),
                  h("td", undefined, delta(round.deltaPct)),
                ),
              ),
            ),
          ),
          h(
            "footer",
            { class: "stats-foot" },
            h(
              "span",
              { class: "note" },
              `共 ${m.totalRounds ?? m.rounds.length} 局${m.earliestLabel ? ` · 最早 ${m.earliestLabel}` : ""}`,
            ),
            h("button", { class: "link", type: "button", "data-action": "clear" }, "清空历史"),
          ),
        ]
      : [
          h(
            "div",
            { class: "empty" },
            h("p", { class: "empty__title" }, "还没有训练记录"),
            h("p", { class: "note" }, "先去完成一局点球训练。"),
            h(
              "button",
              { class: "btn btn--primary", type: "button", "data-action": "start" },
              "开始训练",
            ),
          ),
        ]),
  );
}
