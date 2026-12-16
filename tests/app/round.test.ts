import { describe, expect, it } from "vitest";
import { buildRound, spawnerFromParams } from "../../src/app/round";
import { createLogRecorder, snapshotLogSettings } from "../../src/app/log";
import type { SessionConfig, SessionResult, Settings } from "../../src/model/types";
import { defaultSettings, defaultTarget, defaultTraining } from "../../src/store/migrations";

const STARTED_AT = "2026-12-12T10:00:00.000Z";
const STARTED_MS = Date.parse(STARTED_AT);

function settings(over: Partial<Settings> = {}): Settings {
  return { ...defaultSettings(), ...over };
}

function sessionConfig(over: Partial<SessionConfig> = {}): SessionConfig {
  const params = defaultTraining();
  return {
    durationMs: 60_000,
    runId: "run-round",
    settings: defaultSettings(),
    countdownMs: 3_000,
    canvas: { w: 800, h: 600 },
    params,
    spawner: spawnerFromParams(params, 42),
    seed: 42,
    ...over,
  };
}

const result: SessionResult = {
  durationMs: 60_007,
  hits: [{ x: 0.5, y: 0.25, rt: 200, targetId: "t1", targetSpecId: "t_standard", tMs: 200 }],
  clicks: 3,
  seed: 42,
  targetsSeen: 2,
  misses: 0,
  log: null,
};

describe("spawnerFromParams", () => {
  it("把半径、区域、刷新延迟映射进生成器快照", () => {
    const params = { ...defaultTraining(), radiusPx: 22, areaW: 0.5, areaH: 0.4, refreshDelayMs: 120 };
    const spawner = spawnerFromParams(params, 7);
    expect(spawner.timing.delayMs).toBe(120);
    expect(spawner.placement.region).toEqual({ cx: 0.5, cy: 0.5, w: 0.5, h: 0.4 });
    expect(spawner.targets[0]?.radiusPx).toBe(22);
    expect(spawner.seed).toBe(7);
  });
});

describe("buildRound", () => {
  it("组装并通过校验", () => {
    const { round, issues } = buildRound({
      result,
      session: sessionConfig(),
      settings: settings({
        sensitivity: 0.42,
        dpi: 800,
        yawPerCountDeg: 0.07,
        crosshairId: "ch_standard_cyan",
        hitSoundPackId: "hs_click",
        hitFxId: "fx_standard",
      }),
      canvas: { w: 1440, h: 900, dpr: 1.5 },
      startedAt: STARTED_AT,
      suffix: "abcd",
    });

    expect(issues).toEqual([]);
    expect(round.id).toBe(`${STARTED_MS}-abcd`);
    expect(round.mode).toBe("balls");
    expect(round.durationMs).toBe(60_007);
    expect(round.seed).toBe(42);
    expect(round.clicks).toBe(3);
    expect(round.misses).toBe(0);
    expect(round.hits).toHaveLength(1);
    expect(round.input).toEqual({ sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07 });
    expect(round.canvas).toEqual({ w: 1440, h: 900, dpr: 1.5 });
    expect(round.spawner.id).toBe("sp_from_params");
    expect(round.logId).toBeNull();
  });

  it("新位置策略快照随 Round 保存并通过校验", () => {
    const session = sessionConfig();
    session.spawner = {
      ...session.spawner,
      placement: { ...session.spawner.placement, strategy: "distance", maxDistancePx: 150 },
    };
    const { round, issues } = buildRound({
      result,
      session,
      settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(issues).toEqual([]);
    expect(round.spawner.placement).toMatchObject({ strategy: "distance", maxDistancePx: 150 });
  });

  it("到期漏球随会话结果写进对局记录", () => {
    const { round, issues } = buildRound({
      result: { ...result, misses: 2 },
      session: sessionConfig({ spawner: {
        ...sessionConfig().spawner,
        targets: [{ ...defaultTarget(), lifetimeMs: 500, countsAsMiss: true }],
      } }),
      settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(issues).toEqual([]);
    expect(round.misses).toBe(2);
  });

  it("hits 多于 clicks 时返回校验问题而不是抛错", () => {
    const { issues } = buildRound({
      result: { ...result, clicks: 0, hits: result.hits },
      session: sessionConfig(),
      settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(issues.length).toBeGreaterThan(0);
  });

  it("有日志时把 roundId/runId 对齐到 round 并使用开局设置快照", () => {
    const session = sessionConfig({
      settings: settings({ sensitivity: 0.6, crosshairId: "ch_snapshot" }),
    });
    const log = createLogRecorder(60, {
      runId: session.runId,
      canvas: { width: 800, height: 600, dpr: 1 },
      seed: session.seed,
      config: {
        settings: snapshotLogSettings(session.settings),
        training: session.params,
        spawner: session.spawner,
        durationMs: session.durationMs,
        countdownMs: session.countdownMs,
      },
      specs: session.spawner.targets,
    }).finish({ durationMs: 1000, inputHz: 0 });
    const { round, log: aligned, issues } = buildRound({
      result: { ...result, log },
      session,
      // 结束后变化的设置不得覆盖开局快照。
      settings: settings({ sensitivity: 0.2, crosshairId: "ch_late" }),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
      suffix: "abcd",
    });
    expect(issues).toEqual([]);
    expect(aligned?.roundId).toBe(round.id);
    expect(aligned?.runId).toBe(session.runId);
    expect(round.runId).toBe(session.runId);
    expect(round.input.sensitivity).toBe(0.6);
    expect(round.crosshairId).toBe("ch_snapshot");
  });

  it("校准结果随局快照", () => {
    const calibration = {
      schemaVersion: 1 as const,
      method: "swipe360" as const,
      pxPer360: 12_252,
      dpiDeclared: 800,
      pxPerCountEstimate: 1,
      cmPer360Estimate: 38.9,
      measuredAt: STARTED_AT,
      quality: { samples: 3, spreadPct: 1.8 },
    };
    const calibrationSettings = settings({ calibration });
    const { round, issues } = buildRound({
      result,
      session: sessionConfig({ settings: calibrationSettings }),
      settings: calibrationSettings,
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(issues).toEqual([]);
    expect(round.calibration).toEqual(calibration);
  });
});

describe("节奏快照", () => {
  const rhythm = { trackId: "a".repeat(64), displayName: "鼓点.wav", analyzerVersion: "stft-1" };

  it("节奏局写入曲目、出靶数与容差，且通过校验", () => {
    const { round, issues } = buildRound({
      result,
      session: sessionConfig({ rhythm }),
      settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(issues).toEqual([]);
    expect(round.rhythm).toEqual({ ...rhythm, targetsShown: result.targetsSeen, windowMs: 80 });
  });

  it("普通局不写节奏快照，旧局行为不变", () => {
    const { round, issues } = buildRound({
      result,
      session: sessionConfig(),
      settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: STARTED_AT,
    });
    expect(round.rhythm).toBeUndefined();
    expect(issues).toEqual([]);
  });
});
