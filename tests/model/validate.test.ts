import { describe, expect, it } from "vitest";
import {
  validateCrosshair,
  validateRound,
  validateSettings,
} from "../../src/model/validate";
import type {
  CrosshairPreset,
  LineGroup,
  Round,
  Settings,
  SpawnerConfig,
  ValidationIssue,
} from "../../src/model/types";
import { defaultPreferences, defaultTarget } from "../../src/store/migrations";

const paths = (issues: ValidationIssue[]) => issues.map((i) => i.path);

const spawner: SpawnerConfig = {
  schemaVersion: 1,
  id: "sp_default",
  name: "默认",
  timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
  lifetime: { ms: null, countsAsMiss: false },
  placement: {
    strategy: "uniform",
    region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
    minDistancePx: 120,
  },
  size: { radiusPx: 16 },
  targetPick: "weighted",
  targets: [defaultTarget()],
  seed: 20731,
};

function makeRound(over: Partial<Round> = {}): Round {
  const startedAt = "2026-12-11T20:31:00.000Z";
  return {
    id: `${Date.parse(startedAt)}-1a2b`,
    schemaVersion: 1,
    mode: "balls",
    startedAt,
    durationMs: 60034,
    params: {
      durationSec: 60,
      radiusPx: 16,
      areaW: 0.6,
      areaH: 0.6,
      refreshDelayMs: 0,
      preset: "standard",
    },
    canvas: { w: 1440, h: 900, dpr: 1 },
    input: { sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07 },
    calibration: null,
    seed: 20731,
    crosshairId: "ch_standard_cyan",
    spawner,
    hitSoundPackId: "hs_click",
    hitFxId: "fx_standard",
    logId: null,
    clicks: 97,
    hits: [
      { x: 0.426, y: 0.338, rt: 312 },
      { x: 0.611, y: 0.502, rt: 288 },
    ],
    ...over,
  };
}

function makeSettings(over: Partial<Settings> = {}): Settings {
  return {
    schemaVersion: 1,
    sensitivity: 0.42,
    dpi: 800,
    yawPerCountDeg: 0.07,
    invertY: false,
    calibration: null,
    crosshairId: "ch_standard_cyan",
    hitSoundPackId: "hs_click",
    hitFxId: "fx_standard",
    voicePackId: null,
    audio: { masterVolume: 0.8, hitVolume: 0.5, muted: false, hitMuted: false, musicMuted: false },
    logSampleHz: 60,
    preferences: defaultPreferences(),
    ...over,
  };
}

const lineGroup = (over: Partial<LineGroup> = {}): LineGroup => ({
  visible: true,
  segments: 4,
  lengthPx: 6,
  thicknessPx: 2,
  offsetPx: 3,
  opacity: 1,
  rotationDeg: 0,
  ...over,
});

function makeCrosshair(over: Partial<CrosshairPreset> = {}): CrosshairPreset {
  return {
    schemaVersion: 1,
    id: "ch_standard_cyan",
    name: "微十字 · 青",
    color: "#00E5FF",
    scaleWithResolution: true,
    outline: { enabled: true, thicknessPx: 1, opacity: 1 },
    dot: { visible: true, thicknessPx: 1, opacity: 1 },
    inner: lineGroup(),
    outer: lineGroup({ visible: false, lengthPx: 2, thicknessPx: 1, offsetPx: 6 }),
    error: {
      movement: { enabled: true, multiplierPxPerPx: 0 },
      firing: { enabled: true, multiplierPxPerPx: 0 },
    },
    ...over,
  };
}

describe("validateRound", () => {
  it("节奏快照缺失表示普通局；出现时必须自洽", () => {
    const base = makeRound();
    expect(validateRound({ ...base, rhythm: null })).toEqual([]);
    expect(validateRound({ ...base, rhythm: {
      trackId: "a".repeat(64), displayName: "鼓点.wav", analyzerVersion: "stft-1", targetsShown: 12, windowMs: 80,
    } })).toEqual([]);
    expect(paths(validateRound({ ...base, rhythm: {
      trackId: "", displayName: " ", analyzerVersion: "", targetsShown: -1, windowMs: 0,
    } }))).toEqual(expect.arrayContaining([
      "rhythm.trackId", "rhythm.displayName", "rhythm.analyzerVersion", "rhythm.targetsShown", "rhythm.windowMs",
    ]));
  });

  it("命中偏差必须是有限数值，NaN 不入库", () => {
    const base = makeRound();
    expect(paths(validateRound({ ...base, hits: [{ x: 0.5, y: 0.5, rt: 100, beatOffsetMs: NaN }] })))
      .toContain("hits[0].beatOffsetMs");
    expect(validateRound({ ...base, hits: [{ x: 0.5, y: 0.5, rt: 100, beatOffsetMs: 40 }] })).toEqual([]);
  });
  it("合法对局无 issue", () => {
    expect(validateRound(makeRound())).toEqual([]);
  });

  it("命中坐标越界", () => {
    const r = makeRound();
    r.hits[0].x = -0.01;
    r.hits[1].y = 1.01;
    expect(paths(validateRound(r))).toEqual(
      expect.arrayContaining(["hits[0].x", "hits[1].y"]),
    );
  });

  it("rt 必须为整数且 0 < rt ≤ 60000", () => {
    expect(paths(validateRound(makeRound({ hits: [{ x: 0.5, y: 0.5, rt: 0 }] })))).toContain(
      "hits[0].rt",
    );
    expect(paths(validateRound(makeRound({ hits: [{ x: 0.5, y: 0.5, rt: 60001 }] })))).toContain(
      "hits[0].rt",
    );
    expect(
      paths(validateRound(makeRound({ hits: [{ x: 0.5, y: 0.5, rt: 12.5 }] }))),
    ).toContain("hits[0].rt");
  });

  it("拒绝负数和非整数的漏球计数", () => {
    expect(paths(validateRound(makeRound({ misses: -1 })))).toContain("misses");
    expect(paths(validateRound(makeRound({ misses: 0.5 })))).toContain("misses");
  });

  it("命中数不能超过点击数", () => {
    const r = makeRound({ clicks: 1 });
    expect(paths(validateRound(r))).toContain("hits");
  });

  it("durationMs 必须在 (0, (durationSec+5)*1000]", () => {
    expect(paths(validateRound(makeRound({ durationMs: 0 })))).toContain("durationMs");
    expect(paths(validateRound(makeRound({ durationMs: 65001 })))).toContain("durationMs");
  });

  it("startedAt 不可解析 / id 前缀不匹配", () => {
    expect(paths(validateRound(makeRound({ startedAt: "not-a-date" })))).toContain("startedAt");
    expect(paths(validateRound(makeRound({ id: "0-1a2b" })))).toContain("id");
  });

  it("音乐驱动的回合时长允许 1–900 秒，durationMs 仍受 (durationSec+5)*1000 约束", () => {
    const withDuration = (durationSec: number, durationMs: number) => {
      const r = makeRound({ durationMs });
      r.params.durationSec = durationSec;
      return r;
    };
    expect(validateRound(withDuration(4, 4000))).toEqual([]);
    expect(validateRound(withDuration(600, 600000))).toEqual([]);
    expect(validateRound(withDuration(900, 900000))).toEqual([]);
    expect(paths(validateRound(withDuration(0, 4000)))).toContain("params.durationSec");
    expect(paths(validateRound(withDuration(901, 4000)))).toContain("params.durationSec");
    expect(paths(validateRound(withDuration(600, 605001)))).toContain("durationMs");
  });

  it("params 各字段区间", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ durationSec: 0 }, "params.durationSec"],
      [{ durationSec: 901 }, "params.durationSec"],
      [{ durationSec: 60.5 }, "params.durationSec"],
      [{ radiusPx: 1 }, "params.radiusPx"],
      [{ radiusPx: 41 }, "params.radiusPx"],
      [{ areaW: 0.1 }, "params.areaW"],
      [{ areaH: 1.1 }, "params.areaH"],
      [{ refreshDelayMs: -1 }, "params.refreshDelayMs"],
      [{ refreshDelayMs: 301 }, "params.refreshDelayMs"],
      [{ preset: "bogus" }, "params.preset"],
    ];
    for (const [patch, path] of cases) {
      const r = makeRound();
      Object.assign(r.params, patch);
      expect(paths(validateRound(r)), JSON.stringify(patch)).toContain(path);
    }
  });

  it("生成位置策略快照校验：接受新策略与参数，拒绝非法/缺失参数", () => {
    const withPlacement = (placement: Partial<SpawnerConfig["placement"]>) =>
      makeRound({ spawner: { ...spawner, placement: { ...spawner.placement, ...placement } } });
    expect(validateRound(withPlacement({ strategy: "circle", circleRadiusPx: 90 }))).toEqual([]);
    expect(validateRound(withPlacement({ strategy: "x", maxDeltaXPx: 0 }))).toEqual([]);
    expect(validateRound(withPlacement({ strategy: "y", maxDeltaYPx: 10000 }))).toEqual([]);
    expect(validateRound(withPlacement({ strategy: "distance", maxDistancePx: 30 }))).toEqual([]);
    expect(paths(validateRound(withPlacement({ strategy: "bogus" as never }))))
      .toContain("spawner.placement.strategy");
    expect(paths(validateRound(withPlacement({ strategy: "circle", circleRadiusPx: -1 }))))
      .toContain("spawner.placement.circleRadiusPx");
    expect(paths(validateRound(withPlacement({ strategy: "circle", circleRadiusPx: 10001 }))))
      .toContain("spawner.placement.circleRadiusPx");
    expect(paths(validateRound(withPlacement({ strategy: "x", maxDeltaXPx: Number.NaN }))))
      .toContain("spawner.placement.maxDeltaXPx");
    expect(paths(validateRound(withPlacement({ strategy: "y", maxDeltaYPx: undefined }))))
      .toContain("spawner.placement.maxDeltaYPx");
    expect(paths(validateRound(withPlacement({ strategy: "distance", maxDistancePx: undefined }))))
      .toContain("spawner.placement.maxDistancePx");
    expect(paths(validateRound(withPlacement({ strategy: "circle", circleRadiusPx: undefined }))))
      .toContain("spawner.placement.circleRadiusPx");
  });

  it("radiusPx 最小 2 在参数与生成器快照中合法", () => {
    const r = makeRound();
    r.params.radiusPx = 2;
    r.spawner = { ...spawner, size: { radiusPx: 2 }, targets: [{ ...defaultTarget(), radiusPx: 2 }] };
    expect(validateRound(r)).toEqual([]);
  });

  it("clicks 必须是非负整数", () => {
    expect(paths(validateRound(makeRound({ clicks: -1 })))).toContain("clicks");
    expect(paths(validateRound(makeRound({ clicks: 1.5 })))).toContain("clicks");
  });
});

describe("validateSettings", () => {
  it("合法设置无 issue", () => {
    expect(validateSettings(makeSettings())).toEqual([]);
  });

  it("灵敏度 / DPI / 音量 / 采样率区间", () => {
    expect(paths(validateSettings(makeSettings({ sensitivity: 0.01 })))).toContain("sensitivity");
    expect(paths(validateSettings(makeSettings({ sensitivity: 6 })))).toContain("sensitivity");
    expect(paths(validateSettings(makeSettings({ dpi: 50 })))).toContain("dpi");
    expect(paths(validateSettings(makeSettings({ dpi: 800.5 })))).toContain("dpi");
    const badAudio = makeSettings({ audio: { masterVolume: 1.5, hitVolume: 0.5, muted: false, hitMuted: false, musicMuted: false } });
    expect(paths(validateSettings(badAudio))).toContain("audio.masterVolume");
    const badHit = makeSettings({ audio: { ...makeSettings().audio, hitVolume: 1.2 } });
    expect(paths(validateSettings(badHit))).toContain("audio.hitVolume");
    const zeroHit = makeSettings({ audio: { ...makeSettings().audio, hitVolume: 0 } });
    expect(paths(validateSettings(zeroHit))).toEqual([]);
    expect(
      paths(validateSettings({ ...makeSettings(), logSampleHz: 30 as unknown as 60 })),
    ).toContain("logSampleHz");
  });

  it("录制训练偏好必须为布尔值", () => {
    const base = defaultPreferences();
    const v = (over: Partial<typeof base>) =>
      paths(validateSettings(makeSettings({ preferences: { ...base, ...over } })));
    expect(v({})).toEqual([]);
    expect(v({ recordTraining: false })).toEqual([]);
    expect(v({ recordTraining: true })).toEqual([]);
    expect(v({ recordTraining: "yes" as unknown as boolean })).toContain("recordTraining");
    expect(v({ recordTraining: null as unknown as boolean })).toContain("recordTraining");
  });

  it("命中音与背景音乐的静音各自校验", () => {
    const base = makeSettings();
    for (const key of ["hitMuted", "musicMuted"] as const) {
      const bad = { ...base, audio: { ...base.audio, [key]: "yes" as unknown as boolean } };
      expect(paths(validateSettings(bad))).toContain(`audio.${key}`);
    }
  });

  it("轨迹两项始终校验，未启用的策略也不能保留非法值", () => {
    const base = defaultPreferences();
    const trail = (over: Partial<typeof base>) =>
      paths(validateSettings(makeSettings({ preferences: { ...base, ...over } })));
    expect(trail({ trail: true, trailMode: "length", trailLengthPx: 0 })).toContain("trailLengthPx");
    expect(trail({ trail: true, trailMode: "length", trailLengthPx: 300.5 })).toContain("trailLengthPx");
    expect(trail({ trail: true, trailMode: "length", trailLengthPx: 10001 })).toContain("trailLengthPx");
    expect(trail({ trail: true, trailMode: "time", trailLengthMs: 49 })).toContain("trailLengthMs");
    expect(trail({ trail: true, trailMode: "time", trailLengthMs: 5001 })).toContain("trailLengthMs");
    expect(trail({ trail: false, trailMode: "length", trailLengthPx: 0 })).toContain("trailLengthPx");
    expect(trail({ trail: true, trailMode: "time", trailLengthPx: 0 })).toContain("trailLengthPx");
    expect(trail({ trail: false, trailMode: "hit", trailLengthMs: 0 })).toContain("trailLengthMs");
    expect(trail({ trail: true, trailLengthPx: null as unknown as number })).toContain("trailLengthPx");
    expect(trail({ trailMode: "bogus" as never })).toContain("trailMode");
  });

  it("轮长/轮数/音乐循环正交校验,整曲或列表循环需要音乐", () => {
    const base = defaultPreferences();
    const v = (over: Partial<typeof base>) =>
      paths(validateSettings(makeSettings({ preferences: { ...base, ...over } })));
    expect(v({})).toEqual([]);
    expect(v({ durationMode: "bogus" as never })).toContain("durationMode");
    expect(v({ rounds: 0 })).toContain("rounds");
    expect(v({ rounds: 1000 })).toContain("rounds");
    expect(v({ rounds: 2.5 })).toContain("rounds");
    expect(v({ rounds: null })).toEqual([]);
    expect(v({ rounds: 999 })).toEqual([]);
    expect(v({ musicRepeat: "bogus" as never })).toContain("musicRepeat");
    expect(v({ durationMode: "track" })).toContain("musicId");
    expect(v({ musicRepeat: "list" })).toContain("musicId");
    expect(v({ durationMode: "track", rounds: 3, musicRepeat: "single", musicId: "library:x" })).toEqual([]);
    expect(v({ durationMode: "fixed", rounds: null, musicRepeat: "single" })).toEqual([]);
    expect(v({ durationMode: "fixed", rounds: 3, musicRepeat: "list", musicId: "library:x" })).toEqual([]);
  });

  it("脚本引用与参数 JSON 有界校验", () => {
    const base = defaultPreferences();
    const v = (over: Partial<typeof base>) =>
      paths(validateSettings(makeSettings({ preferences: { ...base, ...over } })));
    expect(v({})).toEqual([]);
    for (const script of ["uniform.lua", "center.lua", "circle.lua", "x.lua", "y.lua", "distance.lua", null, "my.lua"]) {
      expect(v({ spawnScript: script })).not.toContain("spawnScript");
    }
    for (const bad of ["", "../x.lua", "a/b.lua", "foo.txt", "Uniform.lua", "CENTER.lua", "a".repeat(129) + ".lua"]) {
      expect(v({ spawnScript: bad })).toContain("spawnScript");
    }
    expect(v({ spawnParams: { a: 1, b: [true, null, "x"] } })).toEqual([]);
    expect(v({ spawnParams: { bad: Number.NaN } })).toContain("spawnParams");
    expect(v({ spawnParams: { bad: Infinity } })).toContain("spawnParams");
    expect(v({ spawnParams: { nested: { deep: { more: { x: 1 } } } } })).toEqual([]);
    let deep: Record<string, unknown> = {};
    const root = deep;
    for (let i = 0; i < 10; i++) { deep.next = {}; deep = deep.next as Record<string, unknown>; }
    expect(v({ spawnParams: root })).toContain("spawnParams");
    expect(v({ spawnParams: { big: "x".repeat(20000) } })).toContain("spawnParams");
  });

  it("短时增强增益/时长始终校验", () => {
    const base = defaultPreferences();
    const v = (over: Partial<typeof base>) =>
      paths(validateSettings(makeSettings({ preferences: { ...base, ...over } })));
    expect(v({})).toEqual([]);
    expect(v({ echoBoostDb: 0, echoBoostMs: 50 })).toEqual([]);
    expect(v({ echoBoostDb: 12, echoBoostMs: 400 })).toEqual([]);
    for (const bad of [-1, 13, 1.5, Number.NaN]) {
      expect(v({ echoBoostDb: bad as number })).toContain("echoBoostDb");
      expect(v({ echoBoostMs: bad as number })).toContain("echoBoostMs");
    }
    expect(v({ echoBoostMs: 49 })).toContain("echoBoostMs");
    expect(v({ echoBoostMs: 401 })).toContain("echoBoostMs");
    expect(v({ echoBoostDb: 100.5 })).toContain("echoBoostDb");
    expect(v({ echoBoostDb: null as unknown as number })).toContain("echoBoostDb");
    expect(v({ echoBoostMs: null as unknown as number })).toContain("echoBoostMs");
  });

  it("空 id 与非法校准被拒绝", () => {
    expect(paths(validateSettings(makeSettings({ crosshairId: "" })))).toContain("crosshairId");
    const s = makeSettings({
      calibration: {
        schemaVersion: 1,
        method: "swipe360",
        pxPer360: 0,
        dpiDeclared: 800,
        pxPerCountEstimate: 1,
        cmPer360Estimate: 48.9,
        measuredAt: "2026-12-11T20:05:00.000Z",
        quality: { samples: 3, spreadPct: -1 },
      },
    });
    const p = paths(validateSettings(s));
    expect(p).toEqual(
      expect.arrayContaining(["calibration.pxPer360", "calibration.quality.spreadPct"]),
    );
  });
});

describe("validateCrosshair", () => {
  it("合法准星无 issue", () => {
    expect(validateCrosshair(makeCrosshair())).toEqual([]);
  });

  it("线组区间：长度/粗细/间隙/不透明度/段数/旋转", () => {
    expect(paths(validateCrosshair(makeCrosshair({ inner: lineGroup({ lengthPx: 0 }) })))).toContain(
      "inner.lengthPx",
    );
    expect(
      paths(validateCrosshair(makeCrosshair({ inner: lineGroup({ thicknessPx: 11 }) }))),
    ).toContain("inner.thicknessPx");
    expect(
      paths(validateCrosshair(makeCrosshair({ outer: lineGroup({ offsetPx: 41 }) }))),
    ).toContain("outer.offsetPx");
    expect(
      paths(validateCrosshair(makeCrosshair({ inner: lineGroup({ opacity: 1.2 }) }))),
    ).toContain("inner.opacity");
    expect(
      paths(
        validateCrosshair(
          makeCrosshair({ inner: lineGroup({ segments: 3 as unknown as 4 }) }),
        ),
      ),
    ).toContain("inner.segments");
    expect(
      paths(
        validateCrosshair(
          makeCrosshair({ inner: lineGroup({ rotationDeg: 30 as unknown as 0 }) }),
        ),
      ),
    ).toContain("inner.rotationDeg");
  });

  it("颜色、中心点、描边、误差倍率", () => {
    expect(paths(validateCrosshair(makeCrosshair({ color: "red" })))).toContain("color");
    expect(
      paths(validateCrosshair(makeCrosshair({ dot: { visible: true, thicknessPx: 0, opacity: 1 } }))),
    ).toContain("dot.thicknessPx");
    expect(
      paths(validateCrosshair(makeCrosshair({ outline: { enabled: true, thicknessPx: 11, opacity: 1 } }))),
    ).toContain("outline.thicknessPx");
    expect(
      paths(
        validateCrosshair(
          makeCrosshair({
            error: {
              movement: { enabled: true, multiplierPxPerPx: 11 },
              firing: { enabled: true, multiplierPxPerPx: 0 },
            },
          }),
        ),
      ),
    ).toContain("error.movement.multiplierPxPerPx");
  });

  it("精灵层字段校验", () => {
    const c = makeCrosshair({
      sprite: { assetId: "", sizePx: 0, anchor: "center", replacesLines: true, opacity: 2 },
    });
    const p = paths(validateCrosshair(c));
    expect(p).toEqual(
      expect.arrayContaining(["sprite.assetId", "sprite.sizePx", "sprite.opacity"]),
    );
  });
});
