/**
 * 结构迁移：把持久化读取到的任意 JSON 抬升为当前 schemaVersion 的对象。
 * 纯函数、不依赖 DOM / 校验模块：缺失字段取默认值，类型不符则替换为默认值。
 * 取值范围校验属于 validate.ts，这里只保证“结构可用”。
 */

import type {
  Calibration,
  CrosshairPreset,
  Hit,
  LocalScriptRecord,
  MusicRepeat,
  Preferences,
  RhythmSnapshot,
  Round,
  RoundParams,
  Settings,
  SpawnerConfig,
  TargetMotion,
  TargetSizeCurve,
  TargetSpec,
} from "../model/types";
import { deriveMisses } from "../model/metrics";

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const num = (v: unknown, def: number): number =>
  typeof v === "number" && Number.isFinite(v) ? v : def;

const int = (v: unknown, def: number): number => {
  const n = num(v, NaN);
  return Number.isFinite(n) ? Math.trunc(n) : def;
};

const str = (v: unknown, def: string): string =>
  typeof v === "string" ? v : def;

const bool = (v: unknown, def: boolean): boolean =>
  typeof v === "boolean" ? v : def;

const oneOf = <T extends string | number>(
  v: unknown,
  allowed: readonly T[],
  def: T,
): T => (allowed.includes(v as T) ? (v as T) : def);

/** 默认准星：4 段内线 + 外框 + 中心点，青色的 Valorant 风格。 */
export function defaultCrosshair(): CrosshairPreset {
  return {
    schemaVersion: 1,
    id: "ch_standard_cyan",
    name: "标准 · 青色",
    color: "#22d3ee",
    scaleWithResolution: true,
    outline: { enabled: true, thicknessPx: 1, opacity: 0.9 },
    dot: { visible: true, thicknessPx: 2, opacity: 1 },
    inner: { visible: true, segments: 4, lengthPx: 6, thicknessPx: 2, offsetPx: 4, opacity: 1, rotationDeg: 0 },
    outer: { visible: true, segments: 4, lengthPx: 4, thicknessPx: 2, offsetPx: 12, opacity: 0.8, rotationDeg: 0 },
    error: {
      movement: { enabled: false, multiplierPxPerPx: 0 },
      firing: { enabled: false, multiplierPxPerPx: 0 },
    },
  };
}

/** 训练参数默认值；与 Setup 屏的「恢复默认参数」一致。 */
export function defaultTraining(): RoundParams {
  return {
    durationSec: 60,
    radiusPx: 16,
    areaW: 0.6,
    areaH: 0.6,
    refreshDelayMs: 0,
    preset: "standard",
  };
}

/** 把任意 JSON 归一为可用训练参数：数值夹到合法区间，枚举回落到 custom。 */
export function migrateTraining(raw: unknown): RoundParams {
  const fallback = defaultTraining();
  if (!isObj(raw)) return fallback;
  const clamp = (v: unknown, min: number, max: number, d: number): number => {
    const n = typeof v === "number" && Number.isFinite(v) ? v : d;
    return Math.min(max, Math.max(min, n));
  };
  const preset = raw.preset;
  return {
    durationSec: Math.round(clamp(raw.durationSec, 10, 300, fallback.durationSec)),
    radiusPx: Math.round(clamp(raw.radiusPx, 2, 40, fallback.radiusPx)),
    areaW: clamp(raw.areaW, 0.2, 1, fallback.areaW),
    areaH: clamp(raw.areaH, 0.2, 1, fallback.areaH),
    refreshDelayMs: Math.round(clamp(raw.refreshDelayMs, 0, 300, fallback.refreshDelayMs)),
    preset:
      preset === "casual" || preset === "standard" || preset === "competitive" || preset === "custom"
        ? preset
        : "custom",
  };
}

/** 出厂设置。每次返回新对象，避免调用方改到共享状态。 */
export function defaultPreferences(): Preferences {
  return {
    rawInput: true, background: "#101929", imageId: "", musicId: "", musicName: "",
    brightness: 0.35, musicVolume: 0.6, targetColor: "#FF8067", hollow: false,
    marker: true, trail: false, trailMode: "hit", trailLengthPx: 300, trailLengthMs: 150,
    mode: "afterHit", intervalMs: 1000, beatStep: 2,
    leadMs: 0, echoBoostDb: 6, echoBoostMs: 150,
    aliveMode: "time", aliveMs: 1200, aliveLimit: 3,
    durationMode: "fixed", rounds: 1, musicRepeat: "single",
    spawnScript: null, spawnParams: {},
    saveHistory: true, recordTraining: false,
  };
}

/** 旧 playPolicy/position 到正交字段和脚本字段的唯一转换入口；保留原始值供校验或清洗。 */
export function legacyPreferenceFields(raw: Obj): {
  durationMode: unknown;
  rounds: unknown;
  musicRepeat: unknown;
  spawnScript: unknown;
  spawnParams: unknown;
} {
  let durationMode: unknown;
  if ("durationMode" in raw) durationMode = raw.durationMode;
  else if (raw.playPolicy === "fixed") durationMode = "fixed";
  else if (raw.playPolicy === "rounds" || raw.playPolicy === "endless-single" || raw.playPolicy === "endless-list") durationMode = "track";
  else durationMode = raw.playPolicy !== undefined ? raw.playPolicy : "fixed";

  let rounds: unknown;
  if ("rounds" in raw) rounds = raw.rounds;
  else if (raw.playPolicy === "rounds") rounds = raw.playRounds ?? 3;
  else if (raw.playPolicy === "endless-single" || raw.playPolicy === "endless-list") rounds = null;
  else rounds = 1;

  const musicRepeat: unknown = "musicRepeat" in raw
    ? raw.musicRepeat
    : raw.playPolicy === "endless-list" ? "list" : "single";

  let spawnScript: unknown;
  if ("spawnScript" in raw) spawnScript = raw.spawnScript;
  else if (raw.position !== undefined
      && !["uniform", "center", "circle", "x", "y", "distance"].includes(String(raw.position))) spawnScript = raw.position;
  else if (raw.position === "uniform" || raw.position === undefined) spawnScript = null;
  else spawnScript = `${String(raw.position)}.lua`;

  let spawnParams: unknown;
  if ("spawnParams" in raw) spawnParams = raw.spawnParams;
  else {
    const params: Record<string, unknown> = {};
    if (raw.spawnScript === undefined && raw.position === "circle") params.radiusPx = raw.positionRadiusPx ?? 120;
    else if (raw.spawnScript === undefined
        && (raw.position === "x" || raw.position === "y" || raw.position === "distance")) {
      params.thresholdPx = raw.positionThresholdPx ?? 200;
    }
    spawnParams = params;
  }
  return { durationMode, rounds, musicRepeat, spawnScript, spawnParams };
}

export function migratePreferences(raw: unknown): Preferences {
  const d = defaultPreferences();
  if (!isObj(raw)) return d;
  const legacy = legacyPreferenceFields(raw);
  const durationMode = legacy.durationMode;
  const rounds = legacy.rounds;
  const musicRepeat = oneOf(legacy.musicRepeat as MusicRepeat, ["single", "list"] as const, "single");
  const spawnScript = legacy.spawnScript;
  const spawnParams = isObj(legacy.spawnParams) ? { ...legacy.spawnParams } : {};
  return {
    rawInput: bool(raw.rawInput, d.rawInput),
    background: str(raw.background, d.background),
    imageId: str(raw.imageId, d.imageId),
    musicId: str(raw.musicId, d.musicId),
    musicName: str(raw.musicName, d.musicName),
    brightness: num(raw.brightness, d.brightness),
    musicVolume: num(raw.musicVolume, d.musicVolume),
    targetColor: str(raw.targetColor, d.targetColor),
    hollow: bool(raw.hollow, d.hollow),
    marker: bool(raw.marker, d.marker),
    trail: bool(raw.trail, d.trail),
    trailMode: oneOf(raw.trailMode, ["hit", "length", "time"] as const, d.trailMode),
    trailLengthPx: num(raw.trailLengthPx, d.trailLengthPx),
    trailLengthMs: num(raw.trailLengthMs, d.trailLengthMs),
    mode: oneOf(raw.mode, ["afterHit", "interval", "music"] as const, d.mode),
    intervalMs: num(raw.intervalMs, d.intervalMs),
    beatStep: num(raw.beatStep, d.beatStep),
    leadMs: num(raw.leadMs, d.leadMs),
    echoBoostDb: num(raw.echoBoostDb, d.echoBoostDb),
    echoBoostMs: num(raw.echoBoostMs, d.echoBoostMs),
    aliveMode: oneOf(raw.aliveMode, ["sticky", "time", "count"] as const, d.aliveMode),
    aliveMs: num(raw.aliveMs, d.aliveMs),
    aliveLimit: num(raw.aliveLimit, d.aliveLimit),
    durationMode: durationMode === "track" || durationMode === "fixed" ? durationMode : (durationMode as never),
    rounds: rounds === null ? null : num(rounds, d.rounds ?? 1),
    musicRepeat: musicRepeat as MusicRepeat,
    spawnScript: spawnScript === null || typeof spawnScript === "string" ? spawnScript : (spawnScript as never),
    spawnParams: spawnParams,
    saveHistory: bool(raw.saveHistory, d.saveHistory),
    recordTraining: bool(raw.recordTraining, d.recordTraining),
  };
}

export function localScriptRecord(raw: unknown): LocalScriptRecord | null {
  if (!isObj(raw)) return null;
  if (raw.schemaVersion !== 1 || typeof raw.name !== "string" || typeof raw.source !== "string"
      || typeof raw.hash !== "string" || typeof raw.bytes !== "number" || !Number.isFinite(raw.bytes)
      || typeof raw.consentedAt !== "string" || raw.name.length === 0 || raw.source.length === 0) return null;
  return {
    schemaVersion: 1,
    name: raw.name,
    source: raw.source,
    bytes: raw.bytes,
    hash: raw.hash,
    consentedAt: raw.consentedAt,
  };
}

export function defaultSettings(): Settings {
  return {
    schemaVersion: 1,
    preferences: defaultPreferences(),
    crosshairScale: 1,
    sensitivity: 0.42,
    dpi: 800,
    yawPerCountDeg: 0.07,
    invertY: false,
    calibration: null,
    crosshairId: "ch_standard_cyan",
    hitSoundPackId: "hs_gaia",
    hitFxId: "fx_standard",
    voicePackId: null,
    audio: { masterVolume: 0.8, hitVolume: 0.5, muted: false, hitMuted: false, musicMuted: false },
    logSampleHz: 120,
  };
}

function migrateCalibration(v: unknown): Calibration | null {
  if (!isObj(v)) return null;
  const pxPer360 = num(v.pxPer360, 0);
  // pxPer360 缺失/非法的校准没有可比性，按未校准处理。
  if (pxPer360 <= 0) return null;
  const quality = isObj(v.quality) ? v.quality : {};
  return {
    schemaVersion: 1,
    method: oneOf(v.method, ["swipe360", "manual"] as const, "manual"),
    pxPer360,
    dpiDeclared: typeof v.dpiDeclared === "number" ? v.dpiDeclared : null,
    pxPerCountEstimate:
      typeof v.pxPerCountEstimate === "number" ? v.pxPerCountEstimate : null,
    cmPer360Estimate:
      typeof v.cmPer360Estimate === "number" ? v.cmPer360Estimate : null,
    measuredAt: str(v.measuredAt, new Date(0).toISOString()),
    quality: {
      samples: int(quality.samples, 1),
      spreadPct: num(quality.spreadPct, 0),
    },
  };
}

export function migrateSettings(raw: unknown): Settings {
  const d = defaultSettings();
  if (!isObj(raw)) return d;
  const audio = isObj(raw.audio) ? raw.audio : {};
  const rawPrefs = isObj(raw.preferences) ? { ...raw.preferences } : {};
  /* 废弃的回声策略在读取旧 localStorage 时显式移除，已有增强参数保留给校验。 */
  delete rawPrefs.echoStrategy;
  return {
    schemaVersion: 1,
    preferences: migratePreferences(rawPrefs),
    crosshairScale: num(raw.crosshairScale, 1),
    sensitivity: num(raw.sensitivity, d.sensitivity),
    dpi: int(raw.dpi, d.dpi),
    yawPerCountDeg: num(raw.yawPerCountDeg, d.yawPerCountDeg),
    invertY: bool(raw.invertY, d.invertY),
    calibration: migrateCalibration(raw.calibration),
    crosshairId: str(raw.crosshairId, d.crosshairId),
    hitSoundPackId: str(raw.hitSoundPackId, d.hitSoundPackId),
    hitFxId: str(raw.hitFxId, d.hitFxId),
    voicePackId: typeof raw.voicePackId === "string" ? raw.voicePackId : null,
    audio: {
      masterVolume: num(audio.masterVolume, d.audio.masterVolume),
      /* 旧 localStorage 没有 hitVolume 时补轻提示默认值；已有数值原样交给校验。 */
      hitVolume: num(audio.hitVolume, d.audio.hitVolume),
      muted: bool(audio.muted, d.audio.muted),
      hitMuted: bool(audio.hitMuted, d.audio.hitMuted),
      musicMuted: bool(audio.musicMuted, d.audio.musicMuted),
    },
    logSampleHz: oneOf(raw.logSampleHz, [0, 60, 120] as const, d.logSampleHz),
  };
}

function migrateMotion(v: unknown): TargetMotion {
  const o = isObj(v) ? v : {};
  const kind = oneOf(o.kind, ["static", "linear", "sine", "path"] as const, "static");
  if (kind === "linear") {
    return {
      kind,
      vxPxPerSec: num(o.vxPxPerSec, 0),
      vyPxPerSec: num(o.vyPxPerSec, 0),
      bounce: bool(o.bounce, false),
    };
  }
  if (kind === "sine") {
    return {
      kind,
      axis: oneOf(o.axis, ["x", "y"] as const, "x"),
      amplitudePx: num(o.amplitudePx, 120),
      periodMs: int(o.periodMs, 2000),
    };
  }
  if (kind === "path") {
    return {
      kind,
      points: Array.isArray(o.points)
        ? o.points.filter(isObj).map((p) => ({ x: num(p.x, 0), y: num(p.y, 0) }))
        : [],
      speedPxPerSec: num(o.speedPxPerSec, 300),
      loop: bool(o.loop, true),
    };
  }
  return { kind: "static" };
}

function migrateSizeCurve(v: unknown): TargetSizeCurve | undefined {
  if (!isObj(v)) return undefined;
  return {
    fromPx: num(v.fromPx, 16),
    toPx: num(v.toPx, 16),
    overMs: int(v.overMs, 1000),
    easing: oneOf(v.easing, ["linear", "easeOut"] as const, "linear"),
  };
}

/** 单个默认靶点：静态、一击、无时限。 */
export function defaultTarget(): TargetSpec {
  return {
    id: "t_standard",
    name: "标准 · 静态",
    weight: 1,
    radiusPx: 16,
    lifetimeMs: null,
    countsAsMiss: false,
    armedMs: 0,
    motion: { kind: "static" },
    hitsRequired: 1,
    scoreWeight: 1,
    visualId: null,
    spawnFxId: null,
    hitFxId: null,
    hitSoundPackId: null,
  };
}

export function migrateTarget(v: unknown): TargetSpec {
  const o = isObj(v) ? v : {};
  const sizeCurve = migrateSizeCurve(o.sizeCurve);
  return {
    id: str(o.id, "t_standard"),
    name: str(o.name, "标准 · 静态"),
    weight: num(o.weight, 1),
    radiusPx: num(o.radiusPx, 16),
    ...(sizeCurve ? { sizeCurve } : {}),
    lifetimeMs: typeof o.lifetimeMs === "number" ? o.lifetimeMs : null,
    countsAsMiss: bool(o.countsAsMiss, false),
    armedMs: int(o.armedMs, 0),
    motion: migrateMotion(o.motion),
    hitsRequired: int(o.hitsRequired, 1),
    scoreWeight: num(o.scoreWeight, 1),
    visualId: typeof o.visualId === "string" ? o.visualId : null,
    spawnFxId: typeof o.spawnFxId === "string" ? o.spawnFxId : null,
    hitFxId: typeof o.hitFxId === "string" ? o.hitFxId : null,
    hitSoundPackId:
      typeof o.hitSoundPackId === "string" ? o.hitSoundPackId : null,
  };
}

function migrateSpawner(v: unknown): SpawnerConfig {
  const o = isObj(v) ? v : {};
  const timing = isObj(o.timing) ? o.timing : {};
  const lifetime = isObj(o.lifetime) ? o.lifetime : {};
  const placement = isObj(o.placement) ? o.placement : {};
  const region = isObj(placement.region) ? placement.region : {};
  const size = isObj(o.size) ? o.size : {};
  const drift = isObj(o.drift) ? o.drift : null;
  const sequence = Array.isArray(placement.sequence)
    ? placement.sequence
        .filter(isObj)
        .map((p) => ({ x: num(p.x, 0), y: num(p.y, 0) }))
    : undefined;
  return {
    schemaVersion: 1,
    id: str(o.id, "sp_default"),
    name: str(o.name, "默认 · 命中即刷"),
    timing: {
      mode: oneOf(timing.mode, ["afterHit", "interval", "manual", "music"] as const, "afterHit"),
      ...(timing.mode === "music" ? {
        beatsMs: Array.isArray(timing.beatsMs) ? timing.beatsMs.filter(Number.isFinite) : [],
        leadMs: int(timing.leadMs, 0), initialLeadMs: int(timing.initialLeadMs, 280), beatStep: int(timing.beatStep, 1),
      } : {}),
      delayMs: int(timing.delayMs, 0),
      jitterMs: int(timing.jitterMs, 0),
      intervalMs: int(timing.intervalMs, 0),
      maxAlive: int(timing.maxAlive, 1),
    },
    lifetime: {
      ms: typeof lifetime.ms === "number" ? lifetime.ms : null,
      countsAsMiss: bool(lifetime.countsAsMiss, false),
    },
    placement: {
      strategy: oneOf(
        placement.strategy,
        ["uniform", "sequence", "script", "center", "circle", "x", "y", "distance"] as const,
        "uniform",
      ),
      region: {
        cx: num(region.cx, 0.5),
        cy: num(region.cy, 0.5),
        w: num(region.w, 0.6),
        h: num(region.h, 0.6),
      },
      minDistancePx: int(placement.minDistancePx, 120),
      ...(sequence ? { sequence } : {}),
      ...(typeof placement.circleRadiusPx === "number" ? { circleRadiusPx: placement.circleRadiusPx } : {}),
      ...(typeof placement.maxDeltaXPx === "number" ? { maxDeltaXPx: placement.maxDeltaXPx } : {}),
      ...(typeof placement.maxDeltaYPx === "number" ? { maxDeltaYPx: placement.maxDeltaYPx } : {}),
      ...(typeof placement.maxDistancePx === "number" ? { maxDistancePx: placement.maxDistancePx } : {}),
    },
    size: { radiusPx: int(size.radiusPx, 16) },
    targetPick: oneOf(o.targetPick, ["weighted", "cycle"] as const, "weighted"),
    targets:
      Array.isArray(o.targets) && o.targets.length > 0
        ? o.targets.filter(isObj).map(migrateTarget)
        : [defaultTarget()],
    ...(drift
      ? {
          drift: {
            vxPxPerSec: num(drift.vxPxPerSec, 0),
            vyPxPerSec: num(drift.vyPxPerSec, 0),
            bounce: bool(drift.bounce, false),
          },
        }
      : {}),
    seed: int(o.seed, 0),
  };
}

function migrateParams(v: unknown): RoundParams {
  const o = isObj(v) ? v : {};
  return {
    // 回合快照允许音乐驱动的 1–900 秒；训练配置的 10–300 限制只在 migrateTraining/validateTraining。
    durationSec: int(o.durationSec, 60),
    radiusPx: int(o.radiusPx, 16),
    areaW: num(o.areaW, 0.6),
    areaH: num(o.areaH, 0.6),
    refreshDelayMs: int(o.refreshDelayMs, 0),
    preset: oneOf(
      o.preset,
      ["custom", "casual", "standard", "competitive"] as const,
      "standard",
    ),
  };
}

function migrateHit(v: unknown): Hit {
  const o = isObj(v) ? v : {};
  return { x: num(o.x, 0), y: num(o.y, 0), rt: int(o.rt, 0),
    ...(typeof o.beatOffsetMs === "number" ? { beatOffsetMs: o.beatOffsetMs } : {}) };
}

/** 节奏快照可选；字段不全就整块丢弃，避免历史显示半截数据。 */
function migrateRhythm(raw: unknown): RhythmSnapshot | null {
  if (!isObj(raw)) return null;
  const trackId = str(raw.trackId, "");
  const displayName = str(raw.displayName, "");
  const analyzerVersion = str(raw.analyzerVersion, "");
  const targetsShown = int(raw.targetsShown, -1);
  const windowMs = int(raw.windowMs, -1);
  return trackId && displayName && analyzerVersion && targetsShown >= 0 && windowMs > 0
    ? { trackId, displayName, analyzerVersion, targetsShown, windowMs }
    : null;
}

/**
 * 结构补全一局记录。返回对象总是可读的，但 id 缺失时为空串——
 * 调用方（RoundStore）据此判断该条目不可用并丢弃。
 */
export function migrateRound(raw: unknown): Round {
  const o = isObj(raw) ? raw : {};
  const canvas = isObj(o.canvas) ? o.canvas : {};
  const input = isObj(o.input) ? o.input : {};
  const defaults = defaultSettings();
  const spawner = migrateSpawner(o.spawner);
  // 旧记录若可能有到期漏球，缺失计数不可反推；不要当作 0。推断规则与 metrics 共用。
  let misses: number | null;
  if (typeof o.misses === "number" && Number.isSafeInteger(o.misses) && o.misses >= 0) {
    misses = o.misses;
  } else if (o.misses === undefined) {
    misses = deriveMisses({ misses: undefined, spawner });
  } else {
    misses = null;
  }
  return {
    id: str(o.id, ""),
    schemaVersion: 1,
    ...(typeof o.runId === "string" && o.runId ? { runId: o.runId } : {}),
    mode: oneOf(o.mode, ["balls"] as const, "balls"),
    startedAt: str(o.startedAt, new Date(0).toISOString()),
    durationMs: int(o.durationMs, 0),
    params: migrateParams(o.params),
    canvas: {
      w: num(canvas.w, 0),
      h: num(canvas.h, 0),
      dpr: num(canvas.dpr, 1),
    },
    input: {
      sensitivity: num(input.sensitivity, defaults.sensitivity),
      dpi: int(input.dpi, defaults.dpi),
      yawPerCountDeg: num(input.yawPerCountDeg, defaults.yawPerCountDeg),
    },
    calibration: migrateCalibration(o.calibration),
    seed: int(o.seed, 0),
    crosshairId: str(o.crosshairId, defaults.crosshairId),
    spawner,
    hitSoundPackId: str(o.hitSoundPackId, defaults.hitSoundPackId),
    hitFxId: str(o.hitFxId, defaults.hitFxId),
    logId: typeof o.logId === "string" ? o.logId : null,
    clicks: int(o.clicks, 0),
    misses,
    hits: Array.isArray(o.hits) ? o.hits.map(migrateHit) : [],
    ...(migrateRhythm(o.rhythm) ? { rhythm: migrateRhythm(o.rhythm) } : {}),
  };
}
