import type { StatsRange, VNode } from "../../model/types";
import { h } from "../dom";

export interface StatsRoundRow {
  startedAtLabel: string;
  /** 模式名，缺省显示「点小球」 */
  modeLabel?: string;
  durationSec: number;
  radiusPx: number;
  hits: number;
  clicks: number;
  accuracy: number | null;
  rtAvg: number | null;
  /** 相对上局的准确率变化，单位百分点；null 显示 — */
  deltaPct?: number | null;
  /** 节奏局合拍率；普通局与旧局为 null */
  beatRatio?: number | null;
  /** 节奏局曲名，随局快照保存，不查曲库 */
  beatTrack?: string | null;
}

export interface StatsModel {
  range: StatsRange;
  rounds: StatsRoundRow[];
  summary?: { accuracy: number | null; rtAvg: number | null };
  clearMessage?: string | null;
  totalRounds?: number;
  earliestLabel?: string;
}

const FILTERS = [
  { id: "all", label: "全部" },
  { id: "7d", label: "7 天" },
  { id: "30d", label: "30 天" },
] as const;

const pct = (value: number | null): string => {
  if (value == null) return "—";
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

const ms = (value: number | null): string => (value == null ? "—" : `${Math.round(value)} ms`);

const delta = (value: number | null | undefined): string => {
  if (value == null) return "—";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}%`;
};

function trend(rounds: StatsRoundRow[]): VNode {
  // History rows arrive latest first; the chart reads oldest to newest.
  const chronological = [...rounds].reverse();
  const maxRt = Math.max(1, ...rounds.map((round) => round.rtAvg ?? 0));
  const x = (i: number): number => chronological.length === 1
    ? 160
    : 20 + i * 280 / (chronological.length - 1);
  const accuracyY = (round: StatsRoundRow): number =>
    Math.round((90 - round.accuracy! * 80) * 100) / 100;
  const reactionY = (round: StatsRoundRow): number =>
    Math.round((90 - round.rtAvg! / maxRt * 80) * 100) / 100;

  const accuracy = chronological.flatMap((round, i) => [
    ...(i > 0 && round.accuracy != null && chronological[i - 1].accuracy != null
      ? [h("line", {
          "data-series": "accuracy", x1: x(i - 1), y1: accuracyY(chronological[i - 1]),
          x2: x(i), y2: accuracyY(round), stroke: "#087a7d", "stroke-width": 2,
        })]
      : []),
    ...(round.accuracy != null
      ? [h("circle", {
          "data-series": "accuracy", cx: x(i), cy: accuracyY(round), r: 4, fill: "#087a7d",
        }, h("title", undefined, `${round.startedAtLabel}：准确率 ${pct(round.accuracy)}`))]
      : []),
  ]);
  const reaction = chronological.flatMap((round, i) => [
    ...(i > 0 && round.rtAvg != null && chronological[i - 1].rtAvg != null
      ? [h("line", {
          "data-series": "reaction", x1: x(i - 1), y1: reactionY(chronological[i - 1]),
          x2: x(i), y2: reactionY(round), stroke: "#ae5a00", "stroke-width": 2,
        })]
      : []),
    ...(round.rtAvg != null
      ? [h("circle", {
          "data-series": "reaction", cx: x(i), cy: reactionY(round), r: 4, fill: "#ae5a00",
        }, h("title", undefined, `${round.startedAtLabel}：平均反应 ${ms(round.rtAvg)}`))]
      : []),
  ]);

  return h(
    "svg",
    {
      class: "stats-trend", width: "100%", height: 160, viewBox: "0 0 320 120",
      role: "img", "aria-labelledby": "stats-trend-title stats-trend-desc",
    },
    h("title", { id: "stats-trend-title" }, "每局准确率与平均反应时间趋势"),
    h(
      "desc",
      { id: "stats-trend-desc" },
      ...chronological.map((round) =>
        `${round.startedAtLabel}：准确率 ${pct(round.accuracy)}，平均反应 ${ms(round.rtAvg)}；`,
      ),
    ),
    h("line", { x1: 20, y1: 90, x2: 300, y2: 90, stroke: "#737b87" }),
    ...(rounds.some((round) => round.accuracy != null)
      ? [h("text", { x: 20, y: 9, fill: "#087a7d", "font-size": 10 }, "100%")]
      : []),
    ...(rounds.some((round) => round.rtAvg != null)
      ? [h("text", { x: 300, y: 9, fill: "#ae5a00", "font-size": 10, "text-anchor": "end" }, `${Math.ceil(maxRt)} ms`)]
      : []),
    h("text", { x: 20, y: 108, fill: "#737b87", "font-size": 10 }, chronological[0].startedAtLabel),
    ...(chronological.length > 1
      ? [h("text", { x: 300, y: 108, fill: "#737b87", "font-size": 10, "text-anchor": "end" },
          chronological[chronological.length - 1].startedAtLabel)]
      : []),
    ...accuracy,
    ...reaction,
  );
}

export function statsScreen(m: StatsModel): VNode {
  const hasRounds = m.rounds.length > 0;
  const columns = ["时间", "模式", "时长", "半径", "命中", "点击", "准确率", "平均反应", "合拍率", "较上局"];

  return h(
    "section",
    { class: "screen screen--stats", "data-screen": "stats" },
    ...(m.clearMessage ? [h("p", { class: "note", role: "status" }, m.clearMessage)] : []),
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
            ...(m.summary
              ? [h("p", { class: "note stats-summary" },
                  `总体准确率 ${pct(m.summary.accuracy)} · 命中平均反应 ${ms(m.summary.rtAvg)}`)]
              : []),
            trend(m.rounds),
            ...(m.rounds.some((round) => round.accuracy == null)
              ? [h("p", { class: "note" }, "旧局未记录到期漏球数，准确率无法还原")]
              : []),
            ...(m.rounds.every((round) => round.accuracy == null)
              ? [h("p", { class: "note" }, "无准确率数据")]
              : []),
            ...(m.rounds.every((round) => round.rtAvg == null)
              ? [h("p", { class: "note" }, "无反应时间数据")]
              : []),
            h(
              "div",
              { class: "legend" },
              h("span", { class: "legend__item", style: "color:#087a7d" }, "● 准确率"),
              h("span", { class: "legend__item", style: "color:#ae5a00" }, "● 平均反应"),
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
                  h("td", undefined, round.modeLabel ?? (round.beatTrack ? "跟拍" : "点小球")),
                  h("td", undefined, `${round.durationSec} s`),
                  h("td", undefined, `${round.radiusPx} px`),
                  h("td", undefined, String(round.hits)),
                  h("td", undefined, String(round.clicks)),
                  h("td", undefined, pct(round.accuracy)),
                  h("td", undefined, ms(round.rtAvg)),
                  h("td", round.beatTrack ? { title: round.beatTrack } : undefined, pct(round.beatRatio ?? null)),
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
              `共 ${m.rounds.length} 局${m.earliestLabel ? ` · 最早 ${m.earliestLabel}` : ""}`,
            ),
            h("button", { class: "link", type: "button", "data-action": "clear" }, "清空历史"),
          ),
        ]
      : [
          h(
            "div",
            { class: "empty" },
            h("p", { class: "empty__title" }, m.totalRounds ? "该时间范围内没有训练记录" : "还没有训练记录"),
            h("p", { class: "note" }, m.totalRounds ? "试试更长的时间范围。" : "先去完成一局点球训练。"),
            h(
              "button",
              { class: "btn btn--primary", type: "button", "data-action": m.totalRounds ? "filter-all" : "start" },
              m.totalRounds ? "查看全部" : "开始训练",
            ),
          ),
        ]),
  );
}
