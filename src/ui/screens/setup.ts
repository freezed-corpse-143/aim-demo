import type { VNode } from "../../model/types";
import { h } from "../dom";

export type SetupPreset = "custom" | "casual" | "standard" | "competitive";

export interface SetupModel {
  durationSec: number;
  radiusPx: number;
  areaWPct: number;
  areaHPct: number;
  refreshDelayMs: number;
  preset: SetupPreset;
  /** 恢复默认参数等失败时由 app 传入；成功不传。 */
  message?: string;
}

const DURATIONS = [30, 60, 120] as const;

const PRESETS = [
  { id: "casual", name: "休闲", hint: "球半径 24 px · 区域 70% · 刷新 150 ms" },
  { id: "standard", name: "标准", hint: "球半径 16 px · 区域 60% · 刷新 0 ms" },
  { id: "competitive", name: "竞技", hint: "球半径 10 px · 区域 50% · 刷新 0 ms" },
] as const;

function controlRow(label: string, value: string, control?: VNode): VNode {
  return h(
    "div",
    { class: "control-row" },
    h("span", { class: "control-row__label" }, label),
    h("span", { class: "control-row__value" }, value),
    ...(control ? [control] : []),
  );
}

export function setupScreen(m: SetupModel): VNode {
  const selected = PRESETS.find((preset) => preset.id === m.preset);
  const previewStyle = `--preview-diameter:${m.radiusPx * 2}px;--preview-area-w:${m.areaWPct}%;--preview-area-h:${m.areaHPct}%`;

  return h(
    "section",
    { class: "screen screen--setup", "data-screen": "setup" },
    h(
      "header",
      { class: "screen__head screen__head--row" },
      h("h1", { class: "screen__title" }, "训练配置"),
      h("a", { class: "link", href: "#/" }, "← 返回首页"),
    ),
    ...(m.message
      ? [h("p", { class: "note setup-message", role: "status", "data-hook": "setup-message" }, m.message)]
      : []),
    h(
      "div",
      { class: "setup-grid" },
      h(
        "div",
        { class: "setup-main" },
        h(
          "div",
          { class: "card" },
          h("p", { class: "card__label" }, "训练规则"),
          controlRow(
            "单局时长",
            `${m.durationSec} s`,
            h(
              "div",
              { class: "chips" },
              ...DURATIONS.map((duration) =>
                h(
                  "button",
                  {
                    class: duration === m.durationSec ? "chip chip--active" : "chip",
                    type: "button",
                    "data-action": `duration-${duration}`,
                    "aria-pressed": duration === m.durationSec ? "true" : "false",
                  },
                  `${duration} s`,
                ),
              ),
            ),
          ),
          controlRow(
            "球半径",
            `${m.radiusPx} px`,
            h("input", {
              class: "slider",
              type: "range",
              min: 8,
              max: 40,
              value: m.radiusPx,
              "data-training": "radiusPx",
              "aria-label": "球半径",
            }),
          ),
          controlRow(
            "生成区域",
            `${m.areaWPct}% × ${m.areaHPct}%`,
            h(
              "div",
              { class: "control-row__controls" },
              h("input", {
                class: "slider",
                type: "range",
                min: 20,
                max: 100,
                value: m.areaWPct,
                "data-training": "areaW",
                "aria-label": "生成区域宽",
              }),
              h("input", {
                class: "slider",
                type: "range",
                min: 20,
                max: 100,
                value: m.areaHPct,
                "data-training": "areaH",
                "aria-label": "生成区域高",
              }),
            ),
          ),
          controlRow(
            "刷新延迟",
            `${m.refreshDelayMs} ms`,
            h("input", {
              class: "slider",
              type: "range",
              min: 0,
              max: 300,
              value: m.refreshDelayMs,
              "data-training": "refreshDelayMs",
              "aria-label": "刷新延迟",
            }),
          ),
          h("p", { class: "note" }, "松手后生效，参数随本局保存"),
        ),
        h(
          "div",
          { class: "card" },
          h("p", { class: "card__label" }, "难度预设"),
          h(
            "div",
            { class: "presets" },
            ...PRESETS.map((preset) =>
              h(
                "button",
                {
                  class: preset.id === m.preset ? "chip chip--active" : "chip",
                  type: "button",
                  "data-action": `preset-${preset.id}`,
                  "aria-pressed": preset.id === m.preset ? "true" : "false",
                },
                preset.name,
              ),
            ),
          ),
          h("p", { class: "note" }, selected ? `${selected.name}：${selected.hint}` : "自定义参数"),
        ),
      ),
      h(
        "aside",
        { class: "setup-side" },
        h(
          "div",
          { class: "preview", "aria-hidden": "true", style: previewStyle },
          h("span", { class: "preview__area" }, h("span", { class: "preview__ball" })),
          h("span", { class: "preview__crosshair" }),
        ),
        h("p", { class: "preview__label" }, "参数预览"),
        h("p", { class: "note" }, "预计每局点击 ≈ 90 次 · 命中率 ≥ 85% 视为稳定"),
        h(
          "button",
          { class: "btn btn--primary", type: "button", "data-action": "start" },
          "开始训练",
        ),
        h("button", { class: "btn", type: "button", "data-action": "reset" }, "恢复默认参数"),
        h("p", { class: "note" }, "开始后浏览器将请求鼠标锁定（Pointer Lock），Esc 暂停"),
      ),
    ),
  );
}
