import { describe, expect, it } from "vitest";
import { defaultSettings, defaultTarget, defaultTraining, migrateRound, migrateSettings, migrateTraining } from "../../src/store/migrations";

const rhythm = { trackId: "a".repeat(64), displayName: "鼓点.wav", analyzerVersion: "stft-1", targetsShown: 24, windowMs: 80 };

describe("migrateSettings 命中音量", () => {
  it("旧 localStorage 缺项补默认，已有值保留", () => {
    expect(defaultSettings().audio.hitVolume).toBe(0.5);
    expect(migrateSettings({ audio: { masterVolume: 0.8 } }).audio.hitVolume).toBe(0.5);
    expect(migrateSettings({ audio: { hitVolume: 0.25 } }).audio.hitVolume).toBe(0.25);
  });
});

describe("migrateSettings 录制训练", () => {
  it("默认关闭，旧配置缺项补 false，已有值保留", () => {
    expect(defaultSettings().preferences!.recordTraining).toBe(false);
    const old = migrateSettings({ preferences: { mode: "afterHit" } }).preferences!;
    expect(old.recordTraining).toBe(false);
    const on = migrateSettings({ preferences: { recordTraining: true } }).preferences!;
    expect(on.recordTraining).toBe(true);
  });
});

describe("migrateSettings 正交进行策略", () => {
  it("缺省为固定单轮;旧四策略迁移为正交 duration/rounds/repeat 并保留旧值", () => {
    const defaults = defaultSettings().preferences!;
    expect(defaults.durationMode).toBe("fixed");
    expect(defaults.rounds).toBe(1);
    expect(defaults.musicRepeat).toBe("single");
    expect("playPolicy" in defaults).toBe(false);
    const fixed = migrateSettings({ preferences: { playPolicy: "fixed", playRounds: 3, musicId: "library:" + "a".repeat(64) } }).preferences!;
    expect(fixed).toMatchObject({ durationMode: "fixed", rounds: 1, musicRepeat: "single", musicId: "library:" + "a".repeat(64) });
    const rounds = migrateSettings({ preferences: { playPolicy: "rounds", playRounds: 4, musicId: "library:" + "a".repeat(64) } }).preferences!;
    expect(rounds).toMatchObject({ durationMode: "track", rounds: 4, musicRepeat: "single" });
    const single = migrateSettings({ preferences: { playPolicy: "endless-single", playRounds: 9, musicId: "library:" + "a".repeat(64) } }).preferences!;
    expect(single).toMatchObject({ durationMode: "track", rounds: null, musicRepeat: "single" });
    const list = migrateSettings({ preferences: { playPolicy: "endless-list", playRounds: 9, musicId: "library:" + "a".repeat(64) } }).preferences!;
    expect(list).toMatchObject({ durationMode: "track", rounds: null, musicRepeat: "list" });
    const bad = migrateSettings({ preferences: { playPolicy: "bogus", playRounds: 0 } }).preferences!;
    expect(bad.durationMode).toBe("bogus");
  });
});

describe("migrateSettings 位置策略迁移为脚本", () => {
  it("默认 uniform 保持无脚本;非 uniform 迁移为内置脚本和基础参数", () => {
    const defaults = defaultSettings().preferences!;
    expect(defaults.spawnScript).toBeNull();
    expect(defaults.spawnParams).toEqual({});
    expect("position" in defaults).toBe(false);
    const uniform = migrateSettings({ preferences: { position: "uniform" } }).preferences!;
    expect(uniform.spawnScript).toBeNull();
    const center = migrateSettings({ preferences: { position: "center" } }).preferences!;
    expect(center.spawnScript).toBe("center.lua");
    const circle = migrateSettings({ preferences: { position: "circle", positionRadiusPx: 88 } }).preferences!;
    expect(circle.spawnScript).toBe("circle.lua");
    expect(circle.spawnParams).toEqual({ radiusPx: 88 });
    const x = migrateSettings({ preferences: { position: "x", positionThresholdPx: 150 } }).preferences!;
    expect(x).toMatchObject({ spawnScript: "x.lua", spawnParams: { thresholdPx: 150 } });
    const bad = migrateSettings({ preferences: { position: "bogus" } }).preferences!;
    expect(bad.spawnScript).toBe("bogus");
  });
});

describe("migrateSettings 命中音乐短时增强", () => {
  it("移除旧 echoStrategy，缺省补 6/150，已有合法参数保留、显式非法值原样留给校验", () => {
    const defaults = defaultSettings().preferences!;
    expect("echoStrategy" in defaults).toBe(false);
    expect(defaults.echoBoostDb).toBe(6);
    expect(defaults.echoBoostMs).toBe(150);
    const old = migrateSettings({ preferences: { mode: "afterHit" } }).preferences!;
    expect("echoStrategy" in old).toBe(false);
    expect(old.echoBoostDb).toBe(6);
    expect(old.echoBoostMs).toBe(150);
    for (const echoStrategy of ["slice", "boost", "bogus"]) {
      const legacy = migrateSettings({
        preferences: { echoStrategy, echoBoostDb: 9, echoBoostMs: 220 },
      }).preferences!;
      expect("echoStrategy" in legacy).toBe(false);
      expect(legacy.echoBoostDb).toBe(9);
      expect(legacy.echoBoostMs).toBe(220);
    }
    const bad = migrateSettings({
      preferences: { echoStrategy: "boost", echoBoostDb: 99, echoBoostMs: 1 },
    }).preferences!;
    expect("echoStrategy" in bad).toBe(false);
    expect(bad.echoBoostDb).toBe(99);
    expect(bad.echoBoostMs).toBe(1);
  });
});

describe("migrateRound 生成位置快照", () => {
  it("保留新策略与参数", () => {
    const round = migrateRound({
      id: "x",
      spawner: {
        placement: {
          strategy: "circle",
          circleRadiusPx: 88,
          maxDeltaXPx: 10,
          maxDeltaYPx: 20,
          maxDistancePx: 30,
        },
      },
    });
    expect(round.spawner.placement).toMatchObject({
      strategy: "circle",
      circleRadiusPx: 88,
      maxDeltaXPx: 10,
      maxDeltaYPx: 20,
      maxDistancePx: 30,
    });
  });
});

describe("migrateRound 音乐驱动时长", () => {
  it("1–900 秒回合参数原样保留，训练配置仍夹在 10–300 秒", () => {
    for (const durationSec of [4, 600]) {
      const round = migrateRound({ durationMs: durationSec * 1000, params: { durationSec } });
      expect(round.params.durationSec).toBe(durationSec);
      expect(round.durationMs).toBe(durationSec * 1000);
    }
    expect(migrateTraining({ durationSec: 4 }).durationSec).toBe(10);
    expect(migrateTraining({ durationSec: 600 }).durationSec).toBe(300);
    expect(migrateTraining({ radiusPx: 1 }).radiusPx).toBe(2);
    expect(migrateTraining({ radiusPx: 2 }).radiusPx).toBe(2);
    expect(migrateTraining({ radiusPx: 41 }).radiusPx).toBe(40);
    expect(defaultSettings().preferences!.durationMode).toBe("fixed");
    expect(defaultTraining().durationSec).toBe(60);
  });
});

describe("migrateRound 节奏快照", () => {
  it("完整快照原样保留，删歌后历史不查曲库", () => {
    expect(migrateRound({ id: "x", rhythm }).rhythm).toEqual(rhythm);
  });

  it("旧局没有快照时保持缺失，不补默认值", () => {
    expect(migrateRound({ id: "x" }).rhythm).toBeUndefined();
    expect(migrateRound({ id: "x", rhythm: null }).rhythm).toBeUndefined();
  });

  it("字段不全或越界就整块丢弃，避免显示半截数据", () => {
    for (const broken of [
      { ...rhythm, trackId: "" }, { ...rhythm, displayName: "" }, { ...rhythm, analyzerVersion: "" },
      { ...rhythm, targetsShown: -1 }, { ...rhythm, windowMs: 0 },
      "鼓点.wav", [],
    ]) {
      expect(migrateRound({ id: "x", rhythm: broken }).rhythm).toBeUndefined();
    }
  });
});

describe("migrateRound 旧局 misses 推断", () => {
  it("非 afterHit 旧局无法还原漏球时保留 null", () => {
    for (const mode of ["interval", "music"] as const) {
      expect(migrateRound({ id: "x", spawner: { timing: { mode } } }).misses).toBeNull();
    }
  });

  it("afterHit 旧局无漏球靶时补 0", () => {
    expect(migrateRound({ id: "x", spawner: { timing: { mode: "afterHit" } } }).misses).toBe(0);
  });

  it("afterHit 旧局含漏球靶时保留 null", () => {
    expect(migrateRound({
      id: "x",
      spawner: {
        timing: { mode: "afterHit" },
        targets: [{ ...defaultTarget(), lifetimeMs: 100, countsAsMiss: true }],
      },
    }).misses).toBeNull();
  });
});
