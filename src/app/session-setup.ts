import type { Preferences, RoundParams, SessionConfig, Settings, SpawnerConfig } from "../model/types";
import { ANALYZER_VERSION, parseMusicRef } from "../model/music-library";
import { isBundledSpawnScript } from "../model/validate";
import { POSITION_MIN_LEAD_MS } from "../game/lua/position";
import { spawnerFromParams } from "./round";
import { clampAutoLeadMs } from "./lead";

export interface SessionSetupInput {
  training: RoundParams;
  preferences: Preferences;
  /** 开局时冻结的实际设置快照，写入 Round 与 RoundLog 头。 */
  settings: Settings;
  /** 连续训练共享的运行标识。 */
  runId: string;
  seed: number;
  canvas: { w: number; h: number; dpr?: number };
  logSampleHz: 0 | 60 | 120;
  /**
   * 本局音乐时窗内的鼓点（相对局内 ms）：
   * music 模式用于排程与脚本拍点；本地脚本在非音乐但可听音乐时也读取它；不写入日志头。
   */
  beats: number[];
  /** 个人历史命中的均值，音乐模式用作开局 lead。 */
  personalLeadMs: number;
  /** 首局默认 3000 ms；连续自动下一局传 0。 */
  countdownMs?: number;
  /** 当前实际曲目引用/名称；无尽列表轮换时覆盖已保存偏好里的曲目。 */
  musicId?: string;
  musicName?: string;
  /** 覆盖本局精确时长(ms)；音乐或整曲策略用当前曲目完整时长。 */
  durationMs?: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 内置位置脚本的默认参数：区域/最小间距/半径/阈值 + 必要定时参数，再由 spawn.params 覆盖。 */
function bundledScriptParams(
  script: string,
  placement: SpawnerConfig["placement"],
  prefs: Preferences,
  leadMs: number | null,
  training: RoundParams,
): Record<string, unknown> {
  const defaults: Record<string, unknown> = {
    region: { ...placement.region },
    minDistancePx: placement.minDistancePx,
    radiusPx: placement.circleRadiusPx ?? 120,
    thresholdPx: placement.maxDistancePx ?? placement.maxDeltaXPx ?? placement.maxDeltaYPx ?? 200,
  };
  if (isBundledSpawnScript(script)) {
    if (prefs.mode === "interval") defaults.intervalMs = prefs.intervalMs;
    else if (prefs.mode === "music") defaults.leadMs = leadMs ?? 0;
    else defaults.delayMs = training.refreshDelayMs;
  }
  const override = prefs.spawnParams ?? {};
  const merged: Record<string, unknown> = { ...defaults, ...override };
  if (isPlainObject(override.region)) merged.region = { ...(defaults.region as Record<string, unknown>), ...override.region };
  return merged;
}

export type SessionSetup =
  | { ok: true; config: SessionConfig }
  | { ok: false; message: string };

/**
 * 把「设置 + 偏好 + 本局音乐时窗」翻译成一份冻结的 SessionConfig。
 * 纯函数：不做 IO、不碰音频，失败以文案返回，由调用方决定展示位置。
 */
export function buildSessionSetup(input: SessionSetupInput): SessionSetup {
  const { training, preferences: prefs, seed } = input;
  const spawner = spawnerFromParams(training, seed);
  const trackMusicId = input.musicId ?? prefs.musicId;
  const trackMusicName = input.musicName ?? prefs.musicName;
  const effectiveSettings = structuredClone(input.settings);
  if (effectiveSettings.preferences) {
    // 列表轮换/单曲多局时，日志与 Round 的冻结设置快照必须记录本轮实际曲目，
    // 不能保留会话初始曲目。
    effectiveSettings.preferences.musicId = trackMusicId;
    effectiveSettings.preferences.musicName = trackMusicName;
  }
  const config: SessionConfig = {
    durationMs: input.durationMs ?? training.durationSec * 1000,
    runId: input.runId,
    settings: effectiveSettings,
    dpr: input.canvas.dpr ?? 1,
    countdownMs: input.countdownMs ?? 3000,
    canvas: { w: input.canvas.w, h: input.canvas.h },
    params: training,
    spawner,
    seed,
    logSampleHz: input.logSampleHz,
  };

  const { timing, placement } = spawner;
  timing.mode = prefs.mode;
  if (prefs.mode === "interval") timing.intervalMs = prefs.intervalMs;
  if (prefs.spawnScript) {
    // maxAlive 始终进入生成器；时间到期的 lifetimeMs/countsAsMiss 仅在显式音乐 time 模式下启用，
    // 避免旧 afterHit/interval 以及 sticky/count 玩家被默认值强制改成 1200ms 到期。
    spawner.timing.maxAlive = prefs.aliveLimit;
    const timed = prefs.mode === "music" && prefs.aliveMode === "time";
    spawner.targets = spawner.targets.map((spec) => ({
      ...spec,
      lifetimeMs: timed ? prefs.aliveMs : null,
      countsAsMiss: timed,
    }));
  }
  let effectiveLead: number | null = null;
  if (prefs.mode === "music") {
    if (!input.beats.length) {
      return { ok: false, message: "当前音乐在训练时段内没有可用鼓点，请更换音乐或调整生成模式。" };
    }
    if (input.beats.length) timing.beatsMs = input.beats;
    timing.leadMs = prefs.leadMs;
    const initialLead = clampAutoLeadMs(input.personalLeadMs);
    if (initialLead !== null) timing.initialLeadMs = initialLead;
    effectiveLead = prefs.leadMs || initialLead;
    timing.beatStep = prefs.beatStep;
    timing.lifetime = { mode: prefs.aliveMode, ms: prefs.aliveMs, limit: prefs.aliveLimit };
  }
  const musicId = input.musicId ?? prefs.musicId;
  const musicName = input.musicName ?? prefs.musicName;
  if (prefs.mode === "music" && input.beats.length > 0) {
    // 只有真正跟拍节奏模式才写 rhythm 快照；普通脚本读到鼓点不等于合拍训练。
    const ref = parseMusicRef(musicId);
    if (ref?.source === "library") {
      config.rhythm = {
        trackId: ref.id,
        displayName: musicName || "本机音乐",
        analyzerVersion: ANALYZER_VERSION,
      };
    }
  }
  config.scriptId = prefs.spawnScript;
  config.scriptHash = null;
  if (prefs.spawnScript) {
    // 音乐拍点唯一来源是 input.beats：内置音乐脚本按 beatStep 抽样；本地脚本读原始拍点。
    const bundled = isBundledSpawnScript(prefs.spawnScript);
    config.scriptParams = bundled
      ? bundledScriptParams(prefs.spawnScript, placement, prefs, effectiveLead, training)
      : structuredClone(prefs.spawnParams ?? {});
    if (input.beats.length) {
      if (prefs.mode === "music") {
        const step = Math.max(1, Math.floor(prefs.beatStep));
        const selected = bundled ? input.beats.filter((_, index) => index % step === 0) : input.beats;
        if (selected.length) config.scriptBeats = selected;
      } else if (!bundled) {
        config.scriptBeats = input.beats;
      }
    }
    if (bundled && prefs.mode === "music") {
      const lead = config.scriptParams?.leadMs;
      if (typeof lead !== "number" || !Number.isFinite(lead)) {
        return { ok: false, message: "内置跟拍脚本缺少有效的出靶提前量，请检查脚本参数 leadMs。" };
      }
      const skipLeadMs = Math.max(0, lead);
      const minBeatMs = skipLeadMs + POSITION_MIN_LEAD_MS;
      if (!config.scriptBeats?.some((beat) => beat >= minBeatMs)) {
        return {
          ok: false,
          message: `当前提前量 ${Math.round(skipLeadMs)} ms 在本轮可用鼓点中没有可安排的出靶拍（至少需要 ${Math.ceil(minBeatMs)} ms），请调小提前量、减小鼓点间隔或更换音乐。`,
        };
      }
      config.scriptBeatPolicy = { skipLeadMs };
    }
  } else if (Object.keys(prefs.spawnParams ?? {}).length > 0) {
    config.scriptParams = structuredClone(prefs.spawnParams);
  }
  return { ok: true, config };
}
