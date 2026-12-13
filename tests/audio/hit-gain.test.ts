import { describe, expect, it } from "vitest";
import { HIT_VOLUME_CEILING, hitVolumeGain } from "../../src/audio/hit-gain";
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
