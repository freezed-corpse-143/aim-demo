import type {
  ConfigV2,
  Preferences,
  RoundParams,
  Settings,
  ValidationIssue,
} from "../model/types";
import { defaultCrosshair, defaultPreferences, defaultSettings, defaultTraining, legacyPreferenceFields } from "../store/migrations";
import { spawnParamsIssue, spawnScriptIssue, validateSettings } from "../model/validate";
import { parseMusicRef } from "../model/music-library";
import type { ConfigSnapshot } from "./config";

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export function validateTrainingParams(t: RoundParams): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string): void => { issues.push({ path, message }); };
  const check = (ok: boolean, path: string, message: string): void => { if (!ok) add(path, message); };
  check(Number.isInteger(t.durationSec) && t.durationSec >= 10 && t.durationSec <= 300, "training.durationSec", "必须是 10–300 的整数");
  check(Number.isInteger(t.radiusPx) && t.radiusPx >= 2 && t.radiusPx <= 40, "training.radiusPx", "必须是 2–40 的整数");
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  check(finite(t.areaW) && t.areaW >= 0.2 && t.areaW <= 1, "training.areaW", "必须是 0.2–1");
  check(finite(t.areaH) && t.areaH >= 0.2 && t.areaH <= 1, "training.areaH", "必须是 0.2–1");
  check(Number.isInteger(t.refreshDelayMs) && t.refreshDelayMs >= 0 && t.refreshDelayMs <= 300, "training.refreshDelayMs", "必须是 0–300 的整数");
  check(["custom", "casual", "standard", "competitive"].includes(t.preset), "training.preset", "未知难度预设");
  return issues;
}

export function toConfigV2(settings: Settings, training: RoundParams): ConfigV2 {
  const p = settings.preferences ?? defaultPreferences();
  return {
    version: 2,
    training: {
      durationSec: p.durationMode === "track" ? "track" : training.durationSec,
      rounds: p.rounds,
      preset: training.preset,
      areaW: training.areaW,
      areaH: training.areaH,
      refreshDelayMs: training.refreshDelayMs,
    },
    spawn: {
      script: p.spawnScript,
      params: p.spawnParams,
      mode: p.mode,
      intervalMs: p.intervalMs,
      beatStep: p.beatStep,
      leadMs: p.leadMs,
      aliveMode: p.aliveMode,
    },
    target: { radiusPx: training.radiusPx, lifetimeMs: p.aliveMs, maxAlive: p.aliveLimit },
    input: { sensitivity: settings.sensitivity, raw: p.rawInput },
    crosshair: { preset: settings.crosshairId === defaultCrosshair().id ? "default" : settings.crosshairId },
    music: { trackId: p.musicId ? p.musicId : null, volume: p.musicVolume, repeat: p.musicRepeat },
    feedback: { volume: settings.audio.hitVolume, boostDb: p.echoBoostDb, boostMs: p.echoBoostMs },
    logging: { sampleHz: settings.logSampleHz },
  };
}

export function formatConfigV2(config: ConfigV2): string {
  return JSON.stringify(config, null, 2);
}

function checkExactKeys(
  obj: Record<string, unknown>,
  required: readonly string[],
  path: string,
  issues: ValidationIssue[],
  optional: readonly string[] = [],
): void {
  for (const key of Object.keys(obj)) {
    if (!required.includes(key) && !optional.includes(key)) {
      issues.push({ path: path ? `${path}.${key}` : key, message: "未知字段" });
    }
  }
  for (const key of required) {
    if (!(key in obj)) issues.push({ path: path ? `${path}.${key}` : key, message: "缺少字段" });
  }
}

function numField(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  lo: number,
  hi: number,
  issues: ValidationIssue[],
  integer = false,
): number | undefined {
  const v = obj[key];
  if (typeof v !== "number" || !Number.isFinite(v) || (integer && !Number.isInteger(v)) || v < lo || v > hi) {
    issues.push({ path: `${path}.${key}`, message: integer ? `必须是 ${lo}–${hi} 的整数` : `必须是 ${lo}–${hi} 的数字` });
    return undefined;
  }
  return v;
}

function section(
  root: Record<string, unknown>,
  key: string,
  keys: readonly string[],
  issues: ValidationIssue[],
  optional: readonly string[] = [],
): Record<string, unknown> | null {
  const value = root[key];
  if (!isObj(value)) {
    issues.push({ path: key, message: "必须是对象" });
    return null;
  }
  checkExactKeys(value, keys, key, issues, optional);
  return value;
}

/** 严格校验配置文件 v2：版本、类型、范围、未知键、脚本名/参数、资源引用与跨字段约束。 */
export function validateConfigV2(raw: unknown): { config: ConfigV2 } | { issues: ValidationIssue[] } {
  const issues: ValidationIssue[] = [];
  if (!isObj(raw)) return { issues: [{ path: "$", message: "顶层必须是对象" }] };
  checkExactKeys(raw, ["version", "training", "spawn", "target", "input", "crosshair", "music", "feedback", "logging"], "", issues);
  if (raw.version !== 2) issues.push({ path: "version", message: "仅支持 version 2" });

  const training = section(raw, "training", ["durationSec", "rounds"], issues, ["preset", "areaW", "areaH", "refreshDelayMs"]);
  const spawn = section(raw, "spawn", ["script", "params"], issues, ["mode", "intervalMs", "beatStep", "leadMs", "aliveMode"]);
  const target = section(raw, "target", ["radiusPx", "lifetimeMs", "maxAlive"], issues);
  const input = section(raw, "input", ["sensitivity", "raw"], issues);
  const crosshair = section(raw, "crosshair", ["preset"], issues);
  const music = section(raw, "music", ["trackId", "volume", "repeat"], issues);
  const feedback = section(raw, "feedback", ["volume", "boostDb", "boostMs"], issues);
  const logging = section(raw, "logging", ["sampleHz"], issues);

  let durationSec: number | "track" | undefined;
  if (training) {
    const d = training.durationSec;
    if (d === "track") durationSec = "track";
    else if (typeof d === "number" && Number.isInteger(d) && d >= 10 && d <= 300) durationSec = d;
    else issues.push({ path: "training.durationSec", message: "必须是 10–300 的整数秒或 \"track\"" });
    const r = training.rounds;
    if (!(r === null || (typeof r === "number" && Number.isInteger(r) && r >= 1 && r <= 999))) {
      issues.push({ path: "training.rounds", message: "必须是 1–999 的整数或 null（手动退出）" });
    }
    if (training.preset !== undefined
        && !["custom", "casual", "standard", "competitive"].includes(String(training.preset))) {
      issues.push({ path: "training.preset", message: "未知难度预设" });
    }
    for (const key of ["areaW", "areaH"] as const) {
      if (training[key] !== undefined) {
        const v = training[key];
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0.2 || v > 1) {
          issues.push({ path: `training.${key}`, message: "必须是 0.2–1 的数字" });
        }
      }
    }
    if (training.refreshDelayMs !== undefined) {
      numField(training, "refreshDelayMs", "training", 0, 300, issues, true);
    }
  }

  let script: string | null | undefined;
  if (spawn) {
    const s = spawn.script;
    const issue = spawnScriptIssue(s);
    if (issue) issues.push({ path: "spawn.script", message: issue });
    else script = s as string | null;
    const paramsIssue = spawnParamsIssue(spawn.params);
    if (paramsIssue) issues.push({ path: "spawn.params", message: paramsIssue });
    if (spawn.mode !== undefined && !["afterHit", "interval", "music"].includes(String(spawn.mode))) {
      issues.push({ path: "spawn.mode", message: "只能是 afterHit / interval / music" });
    }
    if (spawn.intervalMs !== undefined) numField(spawn, "intervalMs", "spawn", 100, 10000, issues, true);
    if (spawn.beatStep !== undefined) numField(spawn, "beatStep", "spawn", 1, 8, issues, true);
    if (spawn.leadMs !== undefined) numField(spawn, "leadMs", "spawn", 0, 2000, issues, true);
    if (spawn.aliveMode !== undefined && !["sticky", "time", "count"].includes(String(spawn.aliveMode))) {
      issues.push({ path: "spawn.aliveMode", message: "只能是 sticky / time / count" });
    }
  }

  let radiusPx: number | undefined;
  if (target) {
    radiusPx = numField(target, "radiusPx", "target", 2, 40, issues, true);
    numField(target, "lifetimeMs", "target", 200, 10000, issues, true);
    numField(target, "maxAlive", "target", 1, 20, issues, true);
  }
  if (input) {
    numField(input, "sensitivity", "input", 0.05, 5, issues);
    if (typeof input.raw !== "boolean") issues.push({ path: "input.raw", message: "必须是布尔值" });
  }
  if (crosshair) {
    if (typeof crosshair.preset !== "string" || crosshair.preset.length === 0 || crosshair.preset.length > 128) {
      issues.push({ path: "crosshair.preset", message: "必须是非空预设名（1–128 字符）" });
    }
  }
  if (music) {
    const track = music.trackId;
    if (track !== null) {
      const ref = parseMusicRef(track);
      if (!ref || ref.source === "none") {
        issues.push({ path: "music.trackId", message: "必须是 null 或合法音乐引用（不含路径/URL）" });
      }
    }
    numField(music, "volume", "music", 0, 1, issues);
    if (music.repeat !== "single" && music.repeat !== "list") {
      issues.push({ path: "music.repeat", message: "只能是 single 或 list" });
    }
  }
  if (feedback) {
    numField(feedback, "volume", "feedback", 0, 1, issues);
    numField(feedback, "boostDb", "feedback", 0, 12, issues, true);
    numField(feedback, "boostMs", "feedback", 50, 400, issues, true);
  }
  if (logging && logging.sampleHz !== 0 && logging.sampleHz !== 60 && logging.sampleHz !== 120) {
    issues.push({ path: "logging.sampleHz", message: "只能是 0 / 60 / 120" });
  }

  const trackId = music && music.trackId === null ? null : music?.trackId;
  if (durationSec === "track" && trackId === null) {
    issues.push({ path: "music.trackId", message: "整曲时长需要有效曲目引用" });
  }
  if (music?.repeat === "list" && trackId === null) {
    issues.push({ path: "music.trackId", message: "列表循环需要有效曲目引用" });
  }
  if (spawn?.mode === "music" && trackId === null) {
    issues.push({ path: "music.trackId", message: "音乐节奏模式需要有效曲目引用" });
  }
  if (issues.length > 0) return { issues };
  return { config: raw as unknown as ConfigV2 };
}

/** 把 v2 配置合并回完整设置；本地外观/音频/录制等非导出字段保持现状。 */
export function applyConfigV2(config: ConfigV2, base: ConfigSnapshot): ConfigSnapshot {
  const settings = structuredClone(base.settings);
  const training = structuredClone(base.training);
  const prefs: Preferences = { ...defaultPreferences(), ...settings.preferences };
  settings.sensitivity = config.input.sensitivity;
  settings.audio = { ...settings.audio, hitVolume: config.feedback.volume };
  settings.logSampleHz = config.logging.sampleHz;
  settings.crosshairId = config.crosshair.preset === "default"
    ? defaultCrosshair().id
    : config.crosshair.preset;
  prefs.rawInput = config.input.raw;
  prefs.durationMode = config.training.durationSec === "track" ? "track" : "fixed";
  prefs.rounds = config.training.rounds;
  if (config.training.durationSec !== "track") training.durationSec = config.training.durationSec;
  if (config.training.areaW !== undefined) training.areaW = config.training.areaW;
  if (config.training.areaH !== undefined) training.areaH = config.training.areaH;
  if (config.training.refreshDelayMs !== undefined) training.refreshDelayMs = config.training.refreshDelayMs;
  if (config.training.preset !== undefined) training.preset = config.training.preset;
  if (config.spawn.mode !== undefined) prefs.mode = config.spawn.mode;
  if (config.spawn.intervalMs !== undefined) prefs.intervalMs = config.spawn.intervalMs;
  if (config.spawn.beatStep !== undefined) prefs.beatStep = config.spawn.beatStep;
  if (config.spawn.leadMs !== undefined) prefs.leadMs = config.spawn.leadMs;
  if (config.spawn.aliveMode !== undefined) prefs.aliveMode = config.spawn.aliveMode;
  prefs.musicVolume = config.music.volume;
  prefs.musicRepeat = config.music.repeat;
  const trackId = config.music.trackId ?? "";
  if (trackId !== prefs.musicId) prefs.musicName = "";
  prefs.musicId = trackId;
  prefs.spawnScript = config.spawn.script;
  prefs.spawnParams = structuredClone(config.spawn.params);
  prefs.aliveMs = config.target.lifetimeMs;
  prefs.aliveLimit = config.target.maxAlive;
  prefs.echoBoostDb = config.feedback.boostDb;
  prefs.echoBoostMs = config.feedback.boostMs;
  if (training.radiusPx !== config.target.radiusPx && config.training.preset === undefined) training.preset = "custom";
  training.radiusPx = config.target.radiusPx;
  settings.preferences = prefs;
  return { settings, training };
}

/* ------------------------------------------------------------------ 旧 v0 配置兼容 */

function legacySettings(raw: unknown): { settings: Settings } | { issues: ValidationIssue[] } {
  if (!isObj(raw)) return { issues: [{ path: "settings", message: "必须是对象" }] };
  const d = defaultSettings();
  const rawPrefs = isObj(raw.preferences) ? { ...raw.preferences } : {};
  delete rawPrefs.echoStrategy;
  const basePrefs: Record<string, unknown> = { ...defaultPreferences(), ...rawPrefs };
  const legacy = legacyPreferenceFields(rawPrefs);
  for (const key of ["durationMode", "rounds", "musicRepeat", "spawnScript", "spawnParams"] as const) {
    if (legacy[key] !== undefined) basePrefs[key] = legacy[key];
  }
  delete basePrefs.playPolicy;
  delete basePrefs.playRounds;
  delete basePrefs.position;
  delete basePrefs.positionRadiusPx;
  delete basePrefs.positionThresholdPx;
  delete basePrefs.echoStrategy;
  const prefs: Record<string, unknown> = {};
  for (const key of Object.keys(defaultPreferences())) {
    if (key in basePrefs) prefs[key] = basePrefs[key];
  }
  const settings: Record<string, unknown> = { ...d };
  for (const key of Object.keys(d)) {
    if (key in raw) settings[key] = raw[key];
  }
  const rawAudio = isObj(raw.audio) ? raw.audio : {};
  const audio: Record<string, unknown> = {};
  for (const key of Object.keys(d.audio)) audio[key] = key in rawAudio ? rawAudio[key] : d.audio[key as keyof typeof d.audio];
  settings.audio = audio;
  settings.preferences = prefs;
  // 只保留当前 schema 已知字段,历史导入中的未知键/杂项不会写回存储。
  for (const key of Object.keys(settings)) {
    if (!(key in d)) delete settings[key];
  }
  const typed = settings as unknown as Settings;
  const issues = validateSettings(typed);
  if (issues.length > 0) return { issues };
  return { settings: typed };
}

export interface ParsedConfigText {
  ok: boolean;
  config?: ConfigV2;
  snapshot?: ConfigSnapshot;
  legacy?: boolean;
  issues: ValidationIssue[];
}

/** 解析 JSON 文本：支持 v2 与旧 v0（settings/training）导入预览，不落库、不加载外部资源。 */
export function parseConfigText(text: string): ParsedConfigText {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, issues: [{ path: "$", message: "不是合法 JSON" }] };
  }
  if (!isObj(parsed)) return { ok: false, issues: [{ path: "$", message: "顶层必须是对象" }] };
  if (parsed.version === 2) {
    const result = validateConfigV2(parsed);
    if ("issues" in result) return { ok: false, issues: result.issues };
    return { ok: true, config: result.config, issues: [] };
  }
  if ("settings" in parsed || "training" in parsed) {
    const settingsResult = legacySettings(parsed.settings);
    if ("issues" in settingsResult) return { ok: false, issues: settingsResult.issues };
    const trainingRaw = parsed.training;
    const training = isObj(trainingRaw)
      ? { ...defaultTraining(), ...trainingRaw }
      : null;
    if (!training) return { ok: false, issues: [{ path: "training", message: "缺少 training" }] };
    const trainingIssues = validateTrainingParams(training as unknown as RoundParams);
    if (trainingIssues.length > 0) return { ok: false, issues: trainingIssues };
    return {
      ok: true,
      legacy: true,
      config: toConfigV2(settingsResult.settings, training as unknown as RoundParams),
      snapshot: { settings: settingsResult.settings, training: training as unknown as RoundParams },
      issues: [],
    };
  }
  return { ok: false, issues: [{ path: "$", message: "缺少 version 2 或旧版 settings/training" }] };
}
