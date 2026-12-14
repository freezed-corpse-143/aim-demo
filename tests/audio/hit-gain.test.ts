import { describe, expect, it } from "vitest";
import { HIT_VOLUME_CEILING, echoHitGain, hitVolumeGain } from "../../src/audio/hit-gain";
import type { Settings } from "../../src/model/types";

const mix = (over: Partial<Settings["audio"]> = {}): Settings["audio"] => ({
  masterVolume: 0.8, hitVolume: 0.5, muted: false, hitMuted: false, musicMuted: false, ...over,
});

describe("hitVolumeGain", () => {
  it("无音乐时以主音量为基准独立可听", () => {
    expect(hitVolumeGain(mix(), 0)).toBeCloseTo(0.8 * 0.5 * HIT_VOLUME_CEILING);
    expect(hitVolumeGain(mix({ hitVolume: 1 }), 0)).toBeCloseTo(0.8 * HIT_VOLUME_CEILING);
  });

  it("可听音乐时用实际通道增益作基准，100% 也只是其 −9 dB", () => {
    const musicGain = 0.8 * 0.6;
    expect(hitVolumeGain(mix({ hitVolume: 1 }), musicGain)).toBeCloseTo(musicGain * HIT_VOLUME_CEILING);
    expect(HIT_VOLUME_CEILING).toBeCloseTo(0.355, 2);
  });

  it("跨标签音乐增益高于当前主音量时仍以主音量为上限", () => {
    expect(hitVolumeGain(mix({ masterVolume: 0.5, hitVolume: 1 }), 0.8)).toBeCloseTo(0.5 * HIT_VOLUME_CEILING);
  });

  it("总静音、命中静音、主音量 0 或命中音量 0 时不回声", () => {
    expect(hitVolumeGain(mix({ muted: true }), 0.48)).toBe(0);
    expect(hitVolumeGain(mix({ hitMuted: true }), 0.48)).toBe(0);
    expect(hitVolumeGain(mix({ masterVolume: 0 }), 0)).toBe(0);
    expect(hitVolumeGain(mix({ hitVolume: 0 }), 0.48)).toBe(0);
  });

  it("越界输入收敛到 0–1，不会突破上限", () => {
    expect(hitVolumeGain(mix({ hitVolume: 5 }), 0)).toBeCloseTo(0.8 * HIT_VOLUME_CEILING);
    expect(hitVolumeGain(mix({ masterVolume: -1 }), 0.48)).toBe(0);
  });
});

describe("echoHitGain", () => {
  it("基准 master .8 / music .6 / hit 1 时为 0.48，比旧 −9 dB 回声高约 9 dB", () => {
    const musicGain = 0.8 * 0.6;
    const gain = echoHitGain(mix({ hitVolume: 1 }), musicGain);
    expect(gain).toBeCloseTo(0.48);
    expect(gain / (musicGain * HIT_VOLUME_CEILING)).toBeCloseTo(Math.pow(10, 9 / 20), 6);
  });

  it("命中音量线性缩放回声增益", () => {
    expect(echoHitGain(mix({ hitVolume: 0.5 }), 0.48)).toBeCloseTo(0.24);
  });

  it("可听音乐接近满幅时按 1 − audibleMusic 留出防削波余量", () => {
    expect(echoHitGain(mix({ hitVolume: 1 }), 0.6)).toBeCloseTo(0.4);
    expect(echoHitGain(mix({ hitVolume: 1 }), 0.8)).toBeCloseTo(0.2);
    expect(echoHitGain(mix({ hitVolume: 1 }), 1)).toBe(0);
  });

  it("跨标签音乐增益高于当前主音量时仍受主音量与余量共同约束", () => {
    expect(echoHitGain(mix({ masterVolume: 0.5, hitVolume: 1 }), 0.8)).toBeCloseTo(0.2);
  });

  it("静音、零音量、无音乐与非法输入都收敛为 0，越界输入夹到 0–1", () => {
    expect(echoHitGain(mix({ muted: true, hitVolume: 1 }), 0.48)).toBe(0);
    expect(echoHitGain(mix({ hitMuted: true, hitVolume: 1 }), 0.48)).toBe(0);
    expect(echoHitGain(mix({ masterVolume: 0, hitVolume: 1 }), 0.48)).toBe(0);
    expect(echoHitGain(mix({ hitVolume: 0 }), 0.48)).toBe(0);
    expect(echoHitGain(mix({ hitVolume: 1 }), 0)).toBe(0);
    expect(echoHitGain(mix({ hitVolume: 1 }), Number.NaN)).toBe(0);
    expect(echoHitGain(mix({ masterVolume: Number.NaN, hitVolume: 1 }), 0.48)).toBe(0);
    expect(echoHitGain(mix({ masterVolume: 5, hitVolume: 5 }), 0.6)).toBeCloseTo(0.4);
    expect(echoHitGain(mix({ masterVolume: -1, hitVolume: 1 }), 0.48)).toBe(0);
  });
});
