import type { Preferences, RoundParams, SessionConfig } from "../model/types";
import { ANALYZER_VERSION, parseMusicRef } from "../model/music-library";
import { spawnerFromParams } from "./round";
import { clampAutoLeadMs } from "./lead";

export interface SessionSetupInput {
  training: RoundParams;
  preferences: Preferences;
  seed: number;
  canvas: { w: number; h: number };
  logSampleHz: 0 | 60 | 120;
  /** music 模式下本局时窗内的鼓点；其他模式忽略。 */
  beats: number[];
  /** 个人历史命中的均值，音乐模式用作开局 lead。 */
  personalLeadMs: number;
  /** 首局默认 3000 ms；连续自动下一局传 0。 */
  countdownMs?: number;
  /** 当前实际曲目引用/名称；无尽列表轮换时覆盖已保存偏好里的曲目。 */
  musicId?: string;
  musicName?: string;
  /** 覆盖本局精确时长(ms)；音乐驱动策略用当前曲目完整时长。 */
  durationMs?: number;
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
  const config: SessionConfig = {
    durationMs: input.durationMs ?? training.durationSec * 1000,
    countdownMs: input.countdownMs ?? 3000,
    canvas: input.canvas,
    params: training,
    spawner,
    seed,
    logSampleHz: input.logSampleHz,
  };

  const { timing, placement } = spawner;
  timing.mode = prefs.mode;
  placement.strategy = prefs.position;
  if (prefs.position === "circle") placement.circleRadiusPx = prefs.positionRadiusPx;
  if (prefs.position === "x") placement.maxDeltaXPx = prefs.positionThresholdPx;
  if (prefs.position === "y") placement.maxDeltaYPx = prefs.positionThresholdPx;
  if (prefs.position === "distance") placement.maxDistancePx = prefs.positionThresholdPx;
  if (prefs.mode === "interval") timing.intervalMs = prefs.intervalMs;
  if (prefs.mode === "music") {
    if (!input.beats.length) {
      return { ok: false, message: "当前音乐在训练时段内没有可用鼓点，请更换音乐或调整生成模式。" };
    }
    timing.beatsMs = input.beats;
    timing.leadMs = prefs.leadMs;
    const initialLead = clampAutoLeadMs(input.personalLeadMs);
    if (initialLead !== null) timing.initialLeadMs = initialLead;
    timing.beatStep = prefs.beatStep;
    timing.lifetime = { mode: prefs.aliveMode, ms: prefs.aliveMs, limit: prefs.aliveLimit };
    const musicId = input.musicId ?? prefs.musicId;
    const musicName = input.musicName ?? prefs.musicName;
    const ref = parseMusicRef(musicId);
    if (ref?.source === "library") {
      config.rhythm = {
        trackId: ref.id,
        displayName: musicName || "本机音乐",
        analyzerVersion: ANALYZER_VERSION,
      };
    }
  }
  return { ok: true, config };
}
