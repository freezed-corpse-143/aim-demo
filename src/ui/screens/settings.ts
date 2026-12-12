import type { VNode } from "../../model/types";
import { h } from "../dom";

export interface SettingsCalibration {
  pxPer360: number;
  cmPer360: number | null;
  spreadPct: number;
}

export interface SettingsModel {
  sensitivity: number;
  dpi: number;
  invertY: boolean;
  calibration: SettingsCalibration | null;
  crosshairName: string;
  crosshairSizePx?: number;
  crosshairGapPx?: number;
  crosshairThicknessPx?: number;
  hitSoundPackName: string;
  hitSoundOptions?: Array<{ id: string; name: string }>;
  hitSoundId?: string;
  hitSoundMessage?: string | null;
  audioNotice?: string;
  voicePackName: string | null;
  /** 0–1 */
  volume: number;
  muted: boolean;
  storedRounds?: number;
  clearMessage?: string | null;
  storageKb?: number;
  appVersion?: string;
}

function field(label: string, value: string, control?: VNode): VNode {
  return h(
    "div",
    { class: "setting-row" },
    h("span", { class: "setting-row__label" }, label),
    h("span", { class: "setting-row__value" }, value),
    ...(control ? [control] : []),
  );
}

export function settingsScreen(m: SettingsModel): VNode {
  const volumePct = Math.round(m.volume * 100);
  const crosshairSize = m.crosshairSizePx == null ? null : `${m.crosshairSizePx} px`;
  const crosshairGap = m.crosshairGapPx == null ? null : `${m.crosshairGapPx} px`;
  const crosshairThickness =
    m.crosshairThicknessPx == null ? null : `${m.crosshairThicknessPx} px`;

  return h(
    "section",
    { class: "screen screen--settings", "data-screen": "settings" },
    h("header", { class: "screen__head" }, h("h1", { class: "screen__title" }, "设置")),
    h(
      "div",
      { class: "settings-grid" },
      h(
        "div",
        { class: "card" },
        h("p", { class: "card__label" }, "输入"),
        field(
          "灵敏度",
          String(m.sensitivity),
          h("input", {
            class: "input",
            type: "number",
            min: 0.05,
            max: 5,
            step: 0.01,
            value: m.sensitivity,
            "data-setting": "sensitivity",
            "aria-label": "灵敏度",
          }),
        ),
        field(
          "DPI",
          String(m.dpi),
          h("input", {
            class: "input",
            type: "number",
            min: 100,
            max: 32000,
            step: 1,
            value: m.dpi,
            "data-setting": "dpi",
            "aria-label": "DPI",
          }),
        ),
        field(
          "反转 Y 轴",
          m.invertY ? "开" : "关",
          h("input", {
            class: "toggle",
            type: "checkbox",
            checked: m.invertY,
            "data-setting": "invertY",
            "aria-label": "反转 Y 轴",
          }),
        ),
        h("p", { class: "note" }, "灵敏度与 DPI 仅用于记录，实际映射以校准结果为准"),
      ),
      h(
        "div",
        { class: "card" },
        h("p", { class: "card__label" }, "360° 校准"),
        h(
          "div",
          { class: "calibration" },
          h("p", { class: "calibration__value" }, m.calibration ? "已校准" : "未校准"),
          m.calibration
            ? h(
                "p",
                { class: "note" },
                `${m.calibration.cmPer360 == null ? "—" : `${m.calibration.cmPer360} cm/360°`} · pxPer360 ${m.calibration.pxPer360} · 偏差 ${m.calibration.spreadPct}%`,
              )
            : h("p", { class: "note" }, "校准后成绩才可横向比较"),
          h(
            "button",
            { class: "btn", type: "button", "data-action": "calibrate" },
            m.calibration ? "重新校准" : "开始校准",
          ),
        ),
      ),
      h(
        "div",
        { class: "card" },
        h("p", { class: "card__label" }, "准星"),
        field("准星预设", m.crosshairName),
        ...(crosshairSize
          ? [field("大小", crosshairSize), field("间隙", crosshairGap ?? "—"), field("描边", crosshairThickness ?? "—")]
          : []),
      ),
      h(
        "div",
        { class: "card" },
        h("p", { class: "card__label" }, "音效"),
        h("p", { class: "note", "data-hud": "audio", "aria-live": "polite" }, m.audioNotice ?? ""),
        field(
          "命中音",
          m.hitSoundPackName,
          h(
            "select",
            { "data-setting": "hitSoundPackId", "aria-label": "命中音" },
            ...(m.hitSoundOptions ?? [{ id: m.hitSoundId ?? "hs_click", name: m.hitSoundPackName }]).map(
              (option) =>
                h(
                  "option",
                  { value: option.id, selected: option.id === (m.hitSoundId ?? "hs_click") },
                  option.name,
                ),
            ),
          ),
        ),
        field(
          "导入命中音",
          "wav / mp3 / ogg，≤ 3 MB",
          h("button", { class: "btn", type: "button", "data-action": "import-hit-sound" }, "选择文件…"),
        ),
        h("input", {
          type: "file",
          accept: "audio/wav,audio/mpeg,audio/ogg,.wav,.mp3,.ogg",
          hidden: true,
          "data-hook": "hit-sound-file",
          "aria-label": "导入命中音",
        }),
        ...(m.hitSoundMessage ? [h("p", { class: "note" }, m.hitSoundMessage)] : []),
        field("语音包", m.voicePackName ?? "关闭"),
        field(
          "主音量",
          `${volumePct}%`,
          h("input", {
            class: "slider",
            type: "range",
            min: 0,
            max: 1,
            step: 0.01,
            value: m.volume,
            "data-setting": "volume",
            "aria-label": "主音量",
          }),
        ),
        field(
          "静音",
          m.muted ? "开" : "关",
          h("input", {
            class: "toggle",
            type: "checkbox",
            checked: m.muted,
            "data-setting": "muted",
            "aria-label": "静音",
          }),
        ),
      ),
      h(
        "div",
        { class: "card" },
        h("p", { class: "card__label" }, "数据"),
        h(
          "p",
          { class: "note" },
          `本地已存 ${m.storedRounds ?? 0} 局 · 占用约 ${m.storageKb ?? 0} KB`,
        ),
        h(
          "button",
          { class: "btn btn--danger", type: "button", "data-action": "clear" },
          "清空全部数据",
        ),
        h("p", { class: "note" }, "清空不可撤销，含设置"),
        ...(m.clearMessage ? [h("p", { class: "note", role: "status" }, m.clearMessage)] : []),
      ),
      h(
        "div",
        { class: "card settings-about" },
        h("p", { class: "card__label" }, "关于"),
        h("p", { class: "note" }, `Aim Demo ${m.appVersion ?? "0.1.0"} · 原型`),
        h("p", { class: "note" }, "基准 1440 × 900 · Pointer Lock 鼠标锁定"),
        h("p", { class: "note" }, "Esc 暂停 · 失焦自动暂停"),
      ),
    ),
    h("p", { class: "screen__foot" }, "设置即时生效并本地保存"),
  );
}
