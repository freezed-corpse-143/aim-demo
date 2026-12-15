import { describe, expect, it } from "vitest";
import { buildSessionSetup, type SessionSetupInput } from "../../src/app/session-setup";
import { ANALYZER_VERSION } from "../../src/model/music-library";
import type { Preferences } from "../../src/model/types";
import { defaultPreferences, defaultTraining } from "../../src/store/migrations";

const TRACK = "a".repeat(64);

function input(over: Partial<SessionSetupInput> = {}, prefs: Partial<Preferences> = {}): SessionSetupInput {
  return {
    training: defaultTraining(),
    preferences: { ...defaultPreferences(), ...prefs },
    seed: 42,
    canvas: { w: 1440, h: 900 },
    logSampleHz: 60,
    beats: [],
    personalLeadMs: 250,
    ...over,
  };
}

describe("buildSessionSetup", () => {
  it("普通模式沿用训练参数、seed 与画布", () => {
    const result = buildSessionSetup(input());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config).toMatchObject({
      durationMs: 60_000,
      countdownMs: 3000,
      canvas: { w: 1440, h: 900 },
      seed: 42,
      logSampleHz: 60,
    });
    expect(result.config.spawner.seed).toBe(42);
    expect(result.config.spawner.timing.mode).toBe("afterHit");
    expect(result.config.rhythm).toBeUndefined();
  });

  it("偏好里的生成模式、位置与间隔覆盖生成器快照", () => {
    const result = buildSessionSetup(input({}, { mode: "interval", intervalMs: 800, position: "center" }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.spawner.timing.mode).toBe("interval");
    expect(result.config.spawner.timing.intervalMs).toBe(800);
    expect(result.config.spawner.placement.strategy).toBe("center");
  });

  it("新位置策略把半径/共享阈值写入 placement 快照", () => {
    const cases: Array<[Partial<Preferences>, Record<string, unknown>]> = [
      [{ position: "circle", positionRadiusPx: 90 }, { strategy: "circle", circleRadiusPx: 90 }],
      [{ position: "x", positionThresholdPx: 35 }, { strategy: "x", maxDeltaXPx: 35 }],
      [{ position: "y", positionThresholdPx: 36 }, { strategy: "y", maxDeltaYPx: 36 }],
      [{ position: "distance", positionThresholdPx: 37 }, { strategy: "distance", maxDistancePx: 37 }],
    ];
    for (const [prefs, expected] of cases) {
      const result = buildSessionSetup(input({}, prefs));
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.config.spawner.placement).toMatchObject(expected);
    }
  });

  it("可覆盖本局精确时长，params 保留传入的训练参数", () => {
    const training = { ...defaultTraining(), durationSec: 60 };
    const result = buildSessionSetup(input({ training, durationMs: 199.5 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.durationMs).toBe(199.5);
    expect(result.config.params.durationSec).toBe(60);
  });

  it("连续局可覆盖倒计时，轮换曲目可覆盖节奏快照引用与名称", () => {
    const rotated = "b".repeat(64);
    const result = buildSessionSetup(input(
      { beats: [500], countdownMs: 0, musicId: `library:${rotated}`, musicName: "轮换曲" },
      { mode: "music", musicId: `library:${TRACK}`, musicName: "原曲" },
    ));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.countdownMs).toBe(0);
    expect(result.config.rhythm).toEqual({
      trackId: rotated,
      displayName: "轮换曲",
      analyzerVersion: ANALYZER_VERSION,
    });
  });

  it("音乐模式写入鼓点、lead、存活策略与节奏快照", () => {
    const beats = [1000, 1500, 2000];
    const result = buildSessionSetup(input(
      { beats },
      { mode: "music", leadMs: 120, beatStep: 2, aliveMode: "count", aliveLimit: 3, musicId: `library:${TRACK}`, musicName: "测试曲" },
    ));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.spawner.timing).toMatchObject({
      mode: "music",
      beatsMs: beats,
      leadMs: 120,
      initialLeadMs: 250,
      beatStep: 2,
      lifetime: { mode: "count", ms: expect.any(Number), limit: 3 },
    });
    expect(result.config.rhythm).toEqual({ trackId: TRACK, displayName: "测试曲", analyzerVersion: ANALYZER_VERSION });
  });

  it("音乐模式下没有鼓点时返回文案而不是抛错", () => {
    const result = buildSessionSetup(input({ beats: [] }, { mode: "music", musicId: `library:${TRACK}` }));
    expect(result).toEqual({
      ok: false,
      message: "当前音乐在训练时段内没有可用鼓点，请更换音乐或调整生成模式。",
    });
  });

  it("旧 IndexedDB 曲目（非本机库）不写节奏快照", () => {
    const result = buildSessionSetup(input(
      { beats: [500] },
      { mode: "music", musicId: "music_3f2b7c1e-0000-4000-8000-000000000000" },
    ));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.rhythm).toBeUndefined();
  });
});

it("自动提前量钳制异常历史均值；手动值不受影响", () => {
  const high = buildSessionSetup(input(
    { personalLeadMs: 5000, beats: [1000] },
    { mode: "music", leadMs: 0, musicId: `library:${TRACK}` },
  ));
  expect(high.ok && high.config.spawner.timing.initialLeadMs).toBe(1000);
  const invalid = buildSessionSetup(input(
    { personalLeadMs: Number.NaN, beats: [1000] },
    { mode: "music", leadMs: 0, musicId: `library:${TRACK}` },
  ));
  expect(invalid.ok && invalid.config.spawner.timing.initialLeadMs).toBeUndefined();
  const manual = buildSessionSetup(input(
    { personalLeadMs: 5000, beats: [1000] },
    { mode: "music", leadMs: 350, musicId: `library:${TRACK}` },
  ));
  expect(manual.ok && manual.config.spawner.timing.leadMs).toBe(350);
});
