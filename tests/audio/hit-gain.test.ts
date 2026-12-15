import { describe, expect, it } from "vitest";
import {
  BOOST_GAIN_CEILING,
  HIT_VOLUME_CEILING,
  attachHitDiagnostics,
  capMusicBoost,
  echoHitGain,
  hitBoostFactor,
  hitVolumeGain,
  musicBoostGain,
} from "../../src/audio/hit-gain";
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

describe("hitBoostFactor 与 capMusicBoost/musicBoostGain", () => {
  it("请求倍数按 dB 计算并由命中音量线性缩放，命中音量 0/静音/0 dB 时为 1", () => {
    expect(hitBoostFactor(mix({ hitVolume: 1 }), 6)).toBeCloseTo(Math.pow(10, 6 / 20));
    expect(hitBoostFactor(mix({ hitVolume: 0.5 }), 6))
      .toBeCloseTo(1 + (Math.pow(10, 6 / 20) - 1) * 0.5);
    expect(hitBoostFactor(mix({ hitVolume: 0 }), 6)).toBe(1);
    expect(hitBoostFactor(mix({ hitMuted: true, hitVolume: 1 }), 6)).toBe(1);
    expect(hitBoostFactor(mix({ muted: true, hitVolume: 1 }), 6)).toBe(1);
    expect(hitBoostFactor(mix({ hitVolume: 1 }), 0)).toBe(1);
    expect(hitBoostFactor(mix({ hitVolume: 1 }), -3)).toBe(1);
    expect(hitBoostFactor(mix({ hitVolume: 1 }), Number.NaN)).toBe(1);
  });

  it("目标增益不压低已有增益，超过 0.98 上限时截断并标记 clipped", () => {
    expect(BOOST_GAIN_CEILING).toBe(0.98);
    expect(capMusicBoost(0.48, 1.5)).toEqual({ target: 0.72, factor: 1.5, clipped: false });
    const capped = capMusicBoost(0.8, 2);
    expect(capped.target).toBe(0.98);
    expect(capped.factor).toBeCloseTo(0.98 / 0.8);
    expect(capped.clipped).toBe(true);
    expect(capMusicBoost(0.99, 1.5)).toEqual({ target: 0.99, factor: 1, clipped: true });
    expect(capMusicBoost(0, 1.5)).toEqual({ target: 0, factor: 1, clipped: false });
    expect(capMusicBoost(0.48, 0.5)).toEqual({ target: 0.48, factor: 1, clipped: false });
  });

  it("组合设置与音乐通道增益：静音/命中静音/零命中音量不增强", () => {
    expect(musicBoostGain(mix({ hitVolume: 1 }), 0.48, 6)).toMatchObject({ clipped: false });
    const boosted = musicBoostGain(mix({ hitVolume: 1 }), 0.48, 6);
    expect(boosted.target).toBeCloseTo(0.48 * Math.pow(10, 6 / 20));
    expect(boosted.factor).toBeCloseTo(Math.pow(10, 6 / 20));
    expect(musicBoostGain(mix({ hitMuted: true, hitVolume: 1 }), 0.48, 6))
      .toEqual({ target: 0.48, factor: 1, clipped: false });
    expect(musicBoostGain(mix({ hitVolume: 0 }), 0.48, 6))
      .toEqual({ target: 0.48, factor: 1, clipped: false });
    expect(musicBoostGain(mix({ muted: true, hitVolume: 1 }), 0.48, 6))
      .toEqual({ target: 0.48, factor: 1, clipped: false });
    expect(musicBoostGain(mix({ hitVolume: 1 }), 0, 6))
      .toEqual({ target: 0, factor: 1, clipped: false });
    const clipped = musicBoostGain(mix({ hitVolume: 1 }), 0.6, 12);
    expect(clipped.target).toBe(0.98);
    expect(clipped.clipped).toBe(true);
  });
});

describe("attachHitDiagnostics", () => {
  const context = {
    contextState: "running",
    sampleRate: 48000,
    baseLatencyMs: 10,
    outputLatencyMs: 40,
    hasSource: 1 as const,
    syncDriftMs: 12.5,
    syncRestarts: 3,
  };

  it("为 pack/click 等路由附上混音、设置、上下文与同步诊断并保留原字段", () => {
    const meta = attachHitDiagnostics(
      { audio: "pack", gain: 0.25, packId: "hs_gaia", sampleIndex: 2 },
      mix({ muted: false, hitMuted: false, musicMuted: true }),
      0.6,
      0.48,
      context,
    );
    expect(meta).toEqual({
      audio: "pack",
      gain: 0.25,
      packId: "hs_gaia",
      sampleIndex: 2,
      musicGain: 0.48,
      masterVolume: 0.8,
      musicVolume: 0.6,
      hitVolume: 0.5,
      muted: 0,
      hitMuted: 0,
      musicMuted: 1,
      contextState: "running",
      sampleRate: 48000,
      baseLatencyMs: 10,
      outputLatencyMs: 40,
      hasSource: 1,
      syncDriftMs: 12.5,
      syncRestarts: 3,
    });
  });

  it("boost 路由的 meta 字段可由 attachHitDiagnostics 原样保留并补齐诊断", () => {
    const meta = attachHitDiagnostics(
      { audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0 },
      mix({ hitVolume: 1 }),
      0.6,
      0.48,
      context,
    );
    expect(meta).toMatchObject({
      audio: "boost",
      gain: 0.72,
      boost: 1.5,
      boostDb: 6,
      durationMs: 150,
      boostClipped: 0,
      musicGain: 0.48,
      hitVolume: 1,
      contextState: "running",
      syncDriftMs: 12.5,
      syncRestarts: 3,
    });
  });

  it("silent 元数据保留 reason/echoBase/contextState，缺失的同步字段不写入", () => {
    const meta = attachHitDiagnostics(
      { audio: "silent", gain: 0, reason: "muted", echoBase: 0.2, contextState: "suspended" },
      mix({ muted: true, musicMuted: true }),
      0.6,
      0,
      {
        contextState: "running",
        sampleRate: 48000,
        baseLatencyMs: 10,
        outputLatencyMs: 40,
        hasSource: 0,
      },
    );
    expect(meta).toEqual({
      audio: "silent",
      gain: 0,
      reason: "muted",
      echoBase: 0.2,
      contextState: "suspended",
      musicGain: 0,
      masterVolume: 0.8,
      musicVolume: 0.6,
      hitVolume: 0.5,
      muted: 1,
      hitMuted: 0,
      musicMuted: 1,
      sampleRate: 48000,
      baseLatencyMs: 10,
      outputLatencyMs: 40,
      hasSource: 0,
    });
    expect(meta).not.toHaveProperty("syncDriftMs");
    expect(meta).not.toHaveProperty("syncRestarts");
  });
});
