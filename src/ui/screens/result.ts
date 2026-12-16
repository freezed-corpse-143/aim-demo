import type { BeatStats, BehaviorStats, RoundStats, RunSummary, VNode } from "../../model/types";
import { h } from "../dom";

export type ResultRecording =
  | {
      status: "ready";
      fileName: string;
      sizeLabel: string;
      durationLabel: string;
      notice?: string;
    }
  | { status: "unavailable"; notice: string };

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
  /** 命中位置：x/y 为相对画布的比例，随局快照保存；旧局可能缺失。 */
  hits?: { x: number; y: number }[];
  /** 当局面板尺寸，用于还原命中区域的长宽比。 */
  area?: { w: number; h: number };
  /** 成绩未写入历史时的页面提示（主动关闭时不传）。 */
  historyNotice?: string;
  /** 未开启录制时不传；失败/不支持/空录像只给提示。 */
  recording?: ResultRecording;
  /** 连续多轮汇总（按总计数派生）。 */
  runSummary?: RunSummary;
  /** 脚本初始化/运行错误提示。 */
  scriptNotice?: string | null;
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
  const areaW = m.area?.w || 1600;
  const areaH = m.area?.h || 1000;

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
    ...(m.historyNotice
      ? [h("p", { class: "note", role: "status", "data-hook": "history-notice" }, m.historyNotice)]
      : []),
    ...(m.scriptNotice
      ? [h("p", { class: "note", role: "status", "data-hook": "script-notice" }, m.scriptNotice)]
      : []),
    ...(m.runSummary
      ? [h(
          "div",
          { class: "card", "data-hook": "run-summary" },
          h("p", { class: "card__label" }, "本次连续训练汇总"),
          h("p", { class: "result-counts" },
            `轮数 ${m.runSummary.rounds} · 总命中 ${m.runSummary.hits} · 总点击 ${m.runSummary.clicks} · 总漏球 ${m.runSummary.misses}`),
          h("p", { class: "result-accuracy" }, pct(m.runSummary.accuracy)),
          h("p", { class: "note" },
            `准确率按总命中 ÷（总点击 + 总漏球）计算 · 平均反应 ${ms(m.runSummary.rtAvg)}`),
        )]
      : []),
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
      ...(m.hits
        ? [
            h("svg", {
              class: "hitmap", role: "img",
              viewBox: `0 0 ${areaW} ${areaH}`,
              style: `--hitmap-w:${areaW};--hitmap-h:${areaH}`,
              "aria-label": `命中位置分布，共 ${m.hits.length} 次命中`,
              "data-hook": "hitmap", "data-hits": String(m.hits.length),
            },
            h("rect", { class: "hitmap__area", x: 0, y: 0, width: areaW, height: areaH }),
            ...m.hits.map((hit) => h("circle", {
              class: "hitmap__hit",
              cx: (hit.x * areaW).toFixed(1),
              cy: (hit.y * areaH).toFixed(1),
              r: m.area && m.area.w < 900 ? 4 : 6,
            }))),
            h("p", { class: "note" }, m.hits.length ? "每点一次命中；越密的地方命中越集中。" : "本局没有命中。"),
          ]
        : [h("p", { class: "note" }, "旧局没有记录命中坐标，无法还原分布。")]),
    ),
    ...(m.recording
      ? m.recording.status === "ready"
        ? [
            h(
              "div",
              { class: "card result-recording", "data-hook": "recording" },
              h("p", { class: "card__label" }, "训练录像"),
              h(
                "p",
                { class: "note" },
                `${m.recording.fileName} · ${m.recording.sizeLabel} · ${m.recording.durationLabel}`,
              ),
              ...(m.recording.notice
                ? [h("p", { class: "note", role: "status", "data-hook": "recording-notice" }, m.recording.notice)]
                : []),
              h(
                "button",
                { class: "btn", type: "button", "data-action": "download-recording" },
                "下载录像",
              ),
              h(
                "p",
                { class: "note" },
                "录像仅保留在当前结算页，刷新、开始下一局或退出后不保留；请手动下载保存。",
              ),
            ),
          ]
        : [h("p", { class: "note", role: "status", "data-hook": "recording-notice" }, m.recording.notice)]
      : []),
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
