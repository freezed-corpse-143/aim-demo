/**
 * 命中音混音规则（纯函数）：
 * - hitVolumeGain（pack/click 回退）保持相对音乐通道的 −9 dB 峰值上限。
 * - echoHitGain 以可听音乐通道基准为 0 dB，并受 1 − audibleMusic 削波余量约束。
 * 样本原 gainDb 由总线另乘。
 */

import type { LogEvent, Settings } from "../model/types";

/** 相对同一音乐通道的峰值上限：−9 dB，线性约 0.355。 */
export const HIT_VOLUME_CEILING = Math.pow(10, -9 / 20);

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

/**
 * @param audio 当前生效的音频设置（静音、主音量、命中音量）。
 * @param musicGain 本局音乐通道实际总增益（已含主音量与音乐静音）；无音乐、未播放或静音时传 0。
 */
export function hitVolumeGain(audio: Settings["audio"], musicGain: number): number {
  if (audio.muted || audio.hitMuted) return 0;
  const master = clamp01(audio.masterVolume);
  const base = musicGain > 0 ? Math.min(master, clamp01(musicGain)) : master;
  return base * clamp01(audio.hitVolume) * HIT_VOLUME_CEILING;
}

/** 回声命中增益：以可听音乐通道为 0 dB 基准，并受 1 − 可听音乐增益的削波余量约束。 */
export function echoHitGain(audio: Settings["audio"], musicGain: number): number {
  if (audio.muted || audio.hitMuted) return 0;
  const master = clamp01(audio.masterVolume);
  const audibleMusic = clamp01(musicGain);
  if (!(audibleMusic > 0)) return 0;
  const base = Math.min(master, audibleMusic);
  const ceiling = Math.min(base, Math.max(0, 1 - audibleMusic));
  return ceiling * clamp01(audio.hitVolume);
}

/** 短时增强后音乐通道允许达到的上限，留出少量削波余量。 */
export const BOOST_GAIN_CEILING = 0.98;

/**
 * 短时增强的请求倍数（≥1）：按请求 dB 与命中音量线性缩放；
 * 总静音/命中静音/命中音量 0/请求 dB ≤ 0 时返回 1（不增强）。
 */
export function hitBoostFactor(audio: Settings["audio"], boostDb: number): number {
  if (audio.muted || audio.hitMuted) return 1;
  const hitVolume = clamp01(audio.hitVolume);
  if (!(hitVolume > 0) || !Number.isFinite(boostDb) || !(boostDb > 0)) return 1;
  return 1 + (Math.pow(10, boostDb / 20) - 1) * hitVolume;
}

export interface MusicBoostGain {
  /** 目标音乐通道增益（≥原增益，≤上限 0.98 或原增益本身）。 */
  target: number;
  /** 实际生效倍数 target / 原增益；无音乐或无增强时为 1。 */
  factor: number;
  /** 请求的目标超过削波上限或被上限限制。 */
  clipped: boolean;
}

/** 把请求倍数夹在音乐通道削波上限内，且绝不降低已有增益。 */
export function capMusicBoost(musicGain: number, requestedFactor: number): MusicBoostGain {
  if (!Number.isFinite(musicGain) || !(musicGain > 0)) return { target: 0, factor: 1, clipped: false };
  const factor = Number.isFinite(requestedFactor) && requestedFactor > 1 ? requestedFactor : 1;
  if (factor === 1) return { target: musicGain, factor: 1, clipped: false };
  const desired = musicGain * factor;
  const target = Math.max(musicGain, Math.min(desired, BOOST_GAIN_CEILING));
  return { target, factor: target / musicGain, clipped: desired > BOOST_GAIN_CEILING };
}

/** 由设置、音乐通道增益和请求 dB 得出短时增强目标；静音/零命中音量不增强。 */
export function musicBoostGain(
  audio: Settings["audio"], musicGain: number, boostDb: number,
): MusicBoostGain {
  const base = Number.isFinite(musicGain) && musicGain > 0 ? musicGain : 0;
  if (!(base > 0) || audio.muted || audio.hitMuted || !(clamp01(audio.hitVolume) > 0)) {
    return { target: base, factor: 1, clipped: false };
  }
  return capMusicBoost(base, hitBoostFactor(audio, boostDb));
}
/** 音乐上下文与同步诊断；缺失字段表示当时不可用，不写入日志。 */
export interface HitContextDiagnostics {
  contextState: string;
  sampleRate: number;
  baseLatencyMs: number;
  outputLatencyMs: number;
  hasSource: 0 | 1;
  syncDriftMs?: number;
  syncRestarts?: number;
}

/**
 * 给任一命中音路由的 meta 附加混音/设置/上下文快照；原 meta 字段优先保留，
 * 不改写 audio/gain/reason/packId/sampleIndex 语义。
 */
export function attachHitDiagnostics(
  meta: NonNullable<LogEvent["meta"]>,
  audio: Settings["audio"],
  musicVolume: number,
  musicGain: number,
  context: HitContextDiagnostics,
): NonNullable<LogEvent["meta"]> {
  const diagnostics: NonNullable<LogEvent["meta"]> = {
    musicGain,
    masterVolume: audio.masterVolume,
    musicVolume,
    hitVolume: audio.hitVolume,
    muted: audio.muted ? 1 : 0,
    hitMuted: audio.hitMuted ? 1 : 0,
    musicMuted: audio.musicMuted ? 1 : 0,
    contextState: context.contextState,
    sampleRate: context.sampleRate,
    baseLatencyMs: context.baseLatencyMs,
    outputLatencyMs: context.outputLatencyMs,
    hasSource: context.hasSource,
  };
  if (context.syncDriftMs !== undefined) diagnostics.syncDriftMs = context.syncDriftMs;
  if (context.syncRestarts !== undefined) diagnostics.syncRestarts = context.syncRestarts;
  return { ...diagnostics, ...meta };
}
