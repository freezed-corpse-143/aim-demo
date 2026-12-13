import type { BeatStats, BehaviorStats, RoundStats, VNode } from "../../model/types";
import { h } from "../dom";

export interface ResultModel {
  stats: RoundStats;
  beatOffsetMs?: number;
  /** 节奏局派生；普通局与旧局不传。 */
  beat?: BeatStats;
  durationSec: number;
  radiusPx: number;
  /** 例如 "标准难度" */
  presetLabel: string;
  /** 例如 "12-11 20:31" */
  startedAtLabel: string;
  /** 行为日志派生指标；未采样时为 null */
  behavior?: BehaviorStats | null;
}

const pct = (value: number | null): string => {
  if (value === null) return "—";
  const n = value * 100;
  return `${Number.isInteger(n) ? n : n.toFixed(1)}%`;
};

const ms = (value: number | null): string => (value == null ? "—" : `${Math.round(value)} ms`);

function stat(label: string, value: string): VNode {
  return h(
    "div",
    { class: "stat" },
    h("span", { class: "stat__label" }, label),
    h("span", { class: "stat__value" }, value),
  );
}

export function resultScreen(m: ResultModel): VNode {
  const s = m.stats;

  return h(
    "section",
    { class: "screen screen--result", "data-screen": "result" },
    h(
      "header",
      { class: "screen__head" },
      h("h1", { class: "screen__title" }, "训练完成"),
      h(
        "p",
        { class: "screen__subtitle" },
        `${m.durationSec} 秒 · 球半径 ${m.radiusPx} px · ${m.presetLabel} · ${m.startedAtLabel}`,
      ),
    ),
    h(
      "div",
      { class: "result-summary" },
      h("p", { class: "card__label" }, "准确率"),
      h("p", { class: "result-accuracy" }, pct(s.accuracy)),
      h("p", { class: "result-counts" }, `命中 ${s.hits} · 点击 ${s.clicks}`),
      ...(m.beatOffsetMs === undefined ? [] : [h("p", { class: "note" },
        `平均节奏偏差：${m.beatOffsetMs < 0 ? "偏早" : m.beatOffsetMs > 0 ? "偏晚" : "同步"} ${Math.abs(m.beatOffsetMs)} ms`)]),
      ...(m.beat
        ? [h("p", { class: "result-counts", "data-hook": "beat" },
            `合拍率 ${pct(m.beat.ratio)} · 落在 ±${m.beat.windowMs} ms 的命中 ${m.beat.onBeat} / 出靶 ${m.beat.shown}`),
          h("p", { class: "note" },
            `节奏偏差中位数 ${ms(m.beat.biasMedianMs)} · 绝对偏差 P90 ${ms(m.beat.absP90Ms)}`)]
        : []),
      ...(s.accuracy === null
        ? [h("p", { class: "note" }, "旧局未记录到期漏球数，准确率无法还原")]
        : []),
    ),
    h(
      "div",
      { class: "stat-grid" },
      stat("命中", String(s.hits)),
      stat("空枪", String(s.empty)),
      stat("总点击", String(s.clicks)),
      stat("平均反应", ms(s.rtAvg)),
      stat("最快", ms(s.rtMin)),
      stat("最慢", ms(s.rtMax)),
    ),
    ...(m.behavior
      ? [
          h(
            "div",
            { class: "stat-grid" },
            stat("轨迹长度", `${Math.round(m.behavior.pathPx)} px`),
            stat("平均速度", `${Math.round(m.behavior.avgSpeedPxPerSec)} px/s`),
            stat("空闲占比", pct(m.behavior.idleRatio)),
            stat("方向反转", String(m.behavior.reversals)),
            stat("抖动", `${m.behavior.jitterPx.toFixed(1)} px`),
            stat(
              "平均距靶",
              m.behavior.avgDistanceToTargetPx == null
                ? "—"
                : `${Math.round(m.behavior.avgDistanceToTargetPx)} px`,
            ),
          ),
        ]
      : []),
    h(
      "div",
      { class: "card result-distribution" },
      h("p", { class: "card__label" }, "命中位置分布"),
      h("div", { class: "hitmap hitmap--placeholder" }, "命中分布图占位"),
    ),
    h(
      "div",
      { class: "result-actions" },
      h(
        "button",
        { class: "btn btn--primary", type: "button", "data-action": "replay" },
        "再来一局（同参）",
      ),
      h("button", { class: "btn", type: "button", "data-action": "setup" }, "调整参数"),
      h("a", { class: "link", href: "#/" }, "返回首页"),
    ),
  );
}
