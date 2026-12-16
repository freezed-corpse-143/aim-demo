import { describe, expect, it } from "vitest";
import { buildSessionSetup, type SessionSetupInput } from "../../src/app/session-setup";
import { ANALYZER_VERSION } from "../../src/model/music-library";
import type { Preferences } from "../../src/model/types";
import { defaultPreferences, defaultSettings, defaultTraining } from "../../src/store/migrations";

const TRACK = "a".repeat(64);

function input(over: Partial<SessionSetupInput> = {}, prefs: Partial<Preferences> = {}): SessionSetupInput {
  return {
    training: defaultTraining(),
    preferences: { ...defaultPreferences(), ...prefs },
    settings: { ...defaultSettings(), preferences: { ...defaultPreferences(), ...prefs } },
    runId: "run-setup",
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
      runId: "run-setup",
      countdownMs: 3000,
      canvas: { w: 1440, h: 900 },
      seed: 42,
      logSampleHz: 60,
    });
    expect(result.config.spawner.seed).toBe(42);
    expect(result.config.spawner.timing.mode).toBe("afterHit");
    expect(result.config.rhythm).toBeUndefined();
  });

  it("偏好里的生成模式与间隔覆盖生成器快照", () => {
    const result = buildSessionSetup(input({}, { mode: "interval", intervalMs: 800 }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.spawner.timing.mode).toBe("interval");
    expect(result.config.spawner.timing.intervalMs).toBe(800);
    expect(result.config.spawner.placement.strategy).toBe("uniform");
  });

  it("内置脚本参数映射:positionScriptParams + 按模式提供单一 timing 键", () => {
    const training = { ...defaultTraining(), refreshDelayMs: 240, areaW: 0.5, areaH: 0.4 };
    const afterHit = buildSessionSetup(input({ training }, { spawnScript: "center.lua" }));
    expect(afterHit.ok).toBe(true);
    if (afterHit.ok) {
      expect(afterHit.config.scriptId).toBe("center.lua");
      expect(afterHit.config.scriptHash).toBeNull();
      expect(afterHit.config.scriptParams).toMatchObject({
        region: { cx: 0.5, cy: 0.5, w: 0.5, h: 0.4 },
        minDistancePx: 0,
        radiusPx: 120,
        thresholdPx: 200,
        delayMs: 240,
      });
      expect(afterHit.config.scriptParams).not.toHaveProperty("intervalMs");
      expect(afterHit.config.scriptParams).not.toHaveProperty("leadMs");
    }
    const interval = buildSessionSetup(input({}, { spawnScript: "circle.lua", mode: "interval", intervalMs: 700, spawnParams: { radiusPx: 90, region: { w: 0.6 } } }));
    expect(interval.ok).toBe(true);
    if (interval.ok) {
      expect(interval.config.scriptParams).toMatchObject({
        radiusPx: 90, intervalMs: 700, region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
      });
      expect(interval.config.scriptParams).not.toHaveProperty("delayMs");
      expect(interval.config.scriptParams).not.toHaveProperty("leadMs");
    }
    const music = buildSessionSetup(input(
      { beats: [480, 960] },
      { spawnScript: "x.lua", mode: "music", leadMs: 120, musicId: `library:${TRACK}` },
    ));
    expect(music.ok).toBe(true);
    if (music.ok) {
      expect(music.config.scriptParams).toMatchObject({ leadMs: 120, thresholdPx: 200 });
      expect(music.config.scriptParams).not.toHaveProperty("delayMs");
      // 默认 beatStep=2:内置音乐脚本只收到每两拍,保持原 JS 跟拍语义。
      expect(music.config.scriptBeats).toEqual([480]);
      expect(music.config.scriptBeatPolicy).toEqual({ skipLeadMs: 120 });
    }
  });

  it("本地脚本只接收 spawnParams;非音乐模式仍可获取 scriptBeats;脚本靶点生命周期按原模式保留", () => {
    const result = buildSessionSetup(input(
      { beats: [300, 600] },
      { spawnScript: "custom.lua", spawnParams: { custom: 1 }, aliveMs: 1500, aliveLimit: 4 },
    ));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.scriptParams).toEqual({ custom: 1 });
    expect(result.config.scriptBeats).toEqual([300, 600]);
    expect(result.config.scriptBeatPolicy).toBeUndefined();
    expect(result.config.spawner.timing.maxAlive).toBe(4);
    // afterHit 旧行为无到期;不能因默认 aliveMode/time 强制 1500ms。
    expect(result.config.spawner.targets[0]).toMatchObject({ lifetimeMs: null, countsAsMiss: false });
    expect(result.config.rhythm).toBeUndefined();

    const timed = buildSessionSetup(input(
      { beats: [1000] },
      { spawnScript: "center.lua", mode: "music", aliveMode: "time", aliveMs: 1500, aliveLimit: 4, musicId: `library:${TRACK}` },
    ));
    expect(timed.ok).toBe(true);
    if (timed.ok) {
      expect(timed.config.scriptParams).toMatchObject({ leadMs: 250 });
      expect(timed.config.spawner.targets[0]).toMatchObject({ lifetimeMs: 1500, countsAsMiss: true });
      expect(timed.config.spawner.timing.maxAlive).toBe(4);
      expect(timed.config.rhythm).toBeDefined();
    }
    const sticky = buildSessionSetup(input(
      { beats: [1000] },
      { spawnScript: "center.lua", mode: "music", aliveMode: "sticky", aliveMs: 1500, aliveLimit: 4, musicId: `library:${TRACK}` },
    ));
    expect(sticky.ok && sticky.config.spawner.targets[0]).toMatchObject({ lifetimeMs: null, countsAsMiss: false });
    const ordinary = buildSessionSetup(input());
    expect(ordinary.ok && ordinary.config.spawner.timing.maxAlive).toBe(1);
    expect(ordinary.ok && ordinary.config.spawner.targets[0]?.lifetimeMs).toBeNull();
    // 普通脚本(非音乐模式)即使有拍点也不写 rhythm 快照。
    const scriptOrdinary = buildSessionSetup(input(
      { beats: [1000] },
      { spawnScript: "center.lua", mode: "afterHit", musicId: `library:${TRACK}` },
    ));
    expect(scriptOrdinary.ok && scriptOrdinary.config.rhythm).toBeUndefined();
    expect(scriptOrdinary.ok && scriptOrdinary.config.scriptBeats).toBeUndefined();
    expect(scriptOrdinary.ok && scriptOrdinary.config.scriptBeatPolicy).toBeUndefined();
  });

  it("内置跟拍脚本开始前校验：提前量+最小提前量无可用拍点则拒绝，正常拍点给出显式策略", () => {
    const tooLate = buildSessionSetup(input(
      { beats: [32, 416, 704], personalLeadMs: 1279 },
      { spawnScript: "center.lua", mode: "music", leadMs: 0, beatStep: 1, musicId: `library:${TRACK}` },
    ));
    expect(tooLate.ok).toBe(false);
    if (!tooLate.ok) {
      expect(tooLate.message).toContain("1000");
      expect(tooLate.message).toContain("没有可安排的");
    }
    // beatStep 抽样后也要满足提前量：每 2 拍只剩 32/704，均早于 1000+32。
    const stepTooLate = buildSessionSetup(input(
      { beats: [32, 416, 704, 1077], personalLeadMs: 1279 },
      { spawnScript: "center.lua", mode: "music", leadMs: 0, beatStep: 2, musicId: `library:${TRACK}` },
    ));
    expect(stepTooLate.ok).toBe(false);
    const valid = buildSessionSetup(input(
      { beats: [32, 416, 704, 1077, 1376], personalLeadMs: 1279 },
      { spawnScript: "center.lua", mode: "music", leadMs: 0, beatStep: 1, aliveMode: "count", aliveLimit: 5, musicId: `library:${TRACK}` },
    ));
    expect(valid.ok).toBe(true);
    if (valid.ok) {
      expect(valid.config.scriptId).toBe("center.lua");
      expect(valid.config.scriptParams).toMatchObject({ leadMs: 1000, thresholdPx: 200 });
      expect(valid.config.scriptBeats).toEqual([32, 416, 704, 1077, 1376]);
      expect(valid.config.scriptBeatPolicy).toEqual({ skipLeadMs: 1000 });
    }
    // 本地自定义脚本与非音乐脚本不套用内置跟拍校验/策略。
    const custom = buildSessionSetup(input(
      { beats: [32, 416] },
      { spawnScript: "custom.lua", spawnParams: { leadMs: 1000 }, mode: "music", musicId: `library:${TRACK}` },
    ));
    expect(custom.ok && custom.config.scriptBeatPolicy).toBeUndefined();
    const nonMusic = buildSessionSetup(input(
      { beats: [] },
      { spawnScript: "center.lua", mode: "interval", intervalMs: 700 },
    ));
    expect(nonMusic.ok).toBe(true);
    if (nonMusic.ok) {
      expect(nonMusic.config.scriptParams).toMatchObject({ intervalMs: 700 });
      expect(nonMusic.config.scriptBeatPolicy).toBeUndefined();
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
    expect(result.config.settings.preferences).toMatchObject({
      musicId: `library:${rotated}`,
      musicName: "轮换曲",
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

  it("音乐模式下没有鼓点时返回文案而不是抛错(脚本也不例外)", () => {
    const result = buildSessionSetup(input({ beats: [] }, { mode: "music", musicId: `library:${TRACK}` }));
    expect(result).toEqual({
      ok: false,
      message: "当前音乐在训练时段内没有可用鼓点，请更换音乐或调整生成模式。",
    });
    const scripted = buildSessionSetup(input({ beats: [] }, { mode: "music", spawnScript: "circle.lua", musicId: `library:${TRACK}` }));
    expect(scripted.ok).toBe(false);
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
