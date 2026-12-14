/**
 * 命中音混音规则（纯函数）：
 * - hitVolumeGain（pack/click 回退）保持相对音乐通道的 −9 dB 峰值上限。
 * - echoHitGain 以可听音乐通道基准为 0 dB，并受 1 − audibleMusic 削波余量约束。
 * 样本原 gainDb 由总线另乘。
 */

import type { Settings } from "../model/types";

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
