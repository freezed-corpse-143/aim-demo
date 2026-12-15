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

describe("migrateSettings 进行策略", () => {
  it("旧配置缺省补 fixed/3，显式非法值原样留给校验", () => {
    const defaults = defaultSettings().preferences!;
    expect(defaults.playPolicy).toBe("fixed");
    expect(defaults.playRounds).toBe(3);
    const old = migrateSettings({ preferences: { mode: "afterHit" } }).preferences!;
    expect(old.playPolicy).toBe("fixed");
    expect(old.playRounds).toBe(3);
    const bad = migrateSettings({ preferences: { playPolicy: "bogus", playRounds: 0 } }).preferences!;
    expect(bad.playPolicy).toBe("bogus");
    expect(bad.playRounds).toBe(0);
  });
});

describe("migrateSettings 生成位置策略", () => {
  it("旧配置补齐位置参数默认值，显式非法值原样留给校验", () => {
    const defaults = defaultSettings().preferences!;
    expect(defaults.position).toBe("uniform");
    expect(defaults.positionRadiusPx).toBe(120);
    expect(defaults.positionThresholdPx).toBe(200);
    const old = migrateSettings({ preferences: { position: "uniform" } }).preferences!;
    expect(old.positionRadiusPx).toBe(120);
    expect(old.positionThresholdPx).toBe(200);
    const bad = migrateSettings({
      preferences: { position: "bogus", positionRadiusPx: -1, positionThresholdPx: 10001 },
    }).preferences!;
    expect(bad.position).toBe("bogus");
    expect(bad.positionRadiusPx).toBe(-1);
    expect(bad.positionThresholdPx).toBe(10001);
  });
});

describe("migrateSettings 命中音乐反馈策略", () => {
  it("缺省补 slice/6/150，显式非法值原样留给校验", () => {
    const defaults = defaultSettings().preferences!;
    expect(defaults.echoStrategy).toBe("slice");
    expect(defaults.echoBoostDb).toBe(6);
    expect(defaults.echoBoostMs).toBe(150);
    const old = migrateSettings({ preferences: { mode: "afterHit" } }).preferences!;
    expect(old.echoStrategy).toBe("slice");
    expect(old.echoBoostDb).toBe(6);
    expect(old.echoBoostMs).toBe(150);
    const bad = migrateSettings({
      preferences: { echoStrategy: "bogus", echoBoostDb: 99, echoBoostMs: 1 },
    }).preferences!;
    expect(bad.echoStrategy).toBe("bogus");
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
    expect(defaultSettings().preferences!.playPolicy).toBe("fixed");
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
