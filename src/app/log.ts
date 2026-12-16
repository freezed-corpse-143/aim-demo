import type {
  LogEventV2,
  LogTargetRow,
  RoundLog,
  RoundLogConfig,
  RoundLogSettingsSnapshot,
  RoundLogV1,
  RoundLogV2,
  Settings,
  TargetEndReason,
  TargetSpec,
} from "../model/types";
import { defaultPreferences } from "../store/migrations";

/** 行为日志留存上限：超过后按写入序淘汰最旧。 */
export const LOG_RETENTION = 50;

/** 单轮最长 900 秒，对应微秒上限。 */
export const MAX_LOG_DURATION_US = 900_000_000;

const MAGIC = [0x41, 0x49, 0x4d, 0x4c]; // AIML
const VERSION = 2;
const PREFIX_BYTES = 10; // magic 4 + version u16 + headerLen u32
const SAMPLE_BYTES = 13; // tUs u32 + x f32 + y f32 + flags u8
const TARGET_BYTES = 27; // id u32 + spawn u32 + end u32 + x/y/radius f32*3 + specId u16 + reason u8

/** V2 设置字段白名单：排除未知历史键、路径、令牌、素材字节和脚本源码。 */
export function snapshotLogSettings(settings: Settings): RoundLogSettingsSnapshot {
  const p = settings.preferences ?? defaultPreferences();
  const c = settings.calibration;
  return {
    schemaVersion: 1,
    preferences: {
      rawInput: p.rawInput,
      background: p.background,
      imageId: p.imageId,
      musicId: p.musicId,
      musicName: p.musicName,
      brightness: p.brightness,
      musicVolume: p.musicVolume,
      targetColor: p.targetColor,
      hollow: p.hollow,
      marker: p.marker,
      trail: p.trail,
      trailMode: p.trailMode,
      trailLengthPx: p.trailLengthPx,
      trailLengthMs: p.trailLengthMs,
      mode: p.mode,
      intervalMs: p.intervalMs,
      beatStep: p.beatStep,
      leadMs: p.leadMs,
      echoBoostDb: p.echoBoostDb,
      echoBoostMs: p.echoBoostMs,
      aliveMode: p.aliveMode,
      aliveMs: p.aliveMs,
      aliveLimit: p.aliveLimit,
      durationMode: p.durationMode,
      rounds: p.rounds,
      musicRepeat: p.musicRepeat,
      spawnScript: p.spawnScript,
      spawnParams: JSON.parse(JSON.stringify(p.spawnParams ?? {})),
      saveHistory: p.saveHistory,
      recordTraining: p.recordTraining,
    },
    crosshairScale: settings.crosshairScale ?? 1,
    sensitivity: settings.sensitivity,
    dpi: settings.dpi,
    yawPerCountDeg: settings.yawPerCountDeg,
    invertY: settings.invertY,
    calibration: c ? {
      schemaVersion: 1,
      method: c.method,
      pxPer360: c.pxPer360,
      dpiDeclared: c.dpiDeclared,
      pxPerCountEstimate: c.pxPerCountEstimate,
      cmPer360Estimate: c.cmPer360Estimate,
      measuredAt: c.measuredAt,
      quality: { samples: c.quality.samples, spreadPct: c.quality.spreadPct },
    } : null,
    crosshairId: settings.crosshairId,
    hitSoundPackId: settings.hitSoundPackId,
    hitFxId: settings.hitFxId,
    voicePackId: settings.voicePackId,
    audio: {
      masterVolume: settings.audio.masterVolume,
      hitVolume: settings.audio.hitVolume,
      muted: settings.audio.muted,
      hitMuted: settings.audio.hitMuted,
      musicMuted: settings.audio.musicMuted,
    },
    logSampleHz: settings.logSampleHz,
  };
}

export interface LogRecorderOptions {
  runId: string;
  canvas: { width: number; height: number; dpr: number };
  seed: number;
  config: RoundLogConfig;
  specs: TargetSpec[];
  scriptId?: string | null;
  scriptHash?: string | null;
}

export interface LogSpawnInput {
  targetId: number;
  specId: number;
  tMs: number;
  /** 归一化坐标，左上原点。 */
  x: number;
  y: number;
  radiusPx: number;
}

export interface LogRecorder {
  /** 记一个实际采样点；tMs 为局内时间（不含暂停），x/y 归一化到 0–1。 */
  sample(tMs: number, x: number, y: number, flags?: number): void;
  /** 记未采到的采样槽数量（不补重复点）。 */
  dropSamples(count: number): void;
  event(event: LogEventV2): void;
  spawnTarget(input: LogSpawnInput): void;
  endTarget(targetId: number, tMs: number, reason: TargetEndReason): void;
  finish(meta: { durationMs: number; inputHz: number }): RoundLogV2;
}

const clamp01 = (value: number): number =>
  Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

const toUs = (tMs: number): number => Math.max(0, Math.round(tMs * 1000));

const cloneJson = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function createLogRecorder(
  sampleHz: 0 | 60 | 120,
  options: LogRecorderOptions,
): LogRecorder {
  const tUsList: number[] = [];
  const xList: number[] = [];
  const yList: number[] = [];
  const flagsList: number[] = [];
  const targets: LogTargetRow[] = [];
  const targetIndex = new Map<number, number>();
  const events: LogEventV2[] = [];
  const config = cloneJson(options.config);
  const specs = cloneJson(options.specs);
  let droppedSamples = 0;
  let lastSampleUs = 0;

  return {
    sample(tMs, x, y, flag = 0) {
      if (sampleHz === 0) return;
      const tUs = Math.max(lastSampleUs, toUs(tMs));
      lastSampleUs = tUs;
      tUsList.push(tUs);
      xList.push(clamp01(x));
      yList.push(clamp01(y));
      flagsList.push(flag & 0xff);
    },

    dropSamples(count) {
      if (sampleHz === 0 || !Number.isFinite(count) || count <= 0) return;
      droppedSamples += Math.floor(count);
    },

    event(event) {
      events.push({ ...event });
    },

    spawnTarget(input) {
      if (targetIndex.has(input.targetId)) throw new Error(`duplicate targetId ${input.targetId}`);
      const spawnUs = toUs(input.tMs);
      targetIndex.set(input.targetId, targets.length);
      targets.push({
        targetId: input.targetId,
        spawnUs,
        endUs: spawnUs,
        x: clamp01(input.x),
        y: clamp01(input.y),
        radiusPx: input.radiusPx,
        specId: input.specId,
        endReason: 4,
      });
    },

    endTarget(targetId, tMs, reason) {
      const index = targetIndex.get(targetId);
      if (index === undefined) throw new Error(`unknown targetId ${targetId}`);
      const row = targets[index]!;
      row.endUs = Math.max(row.spawnUs, toUs(tMs));
      row.endReason = reason;
    },

    finish(meta) {
      const durationUs = Math.max(0, Math.round(meta.durationMs * 1000));
      for (const row of targets) {
        if (row.endUs > durationUs) row.endUs = durationUs;
        if (row.endUs < row.spawnUs) row.endUs = row.spawnUs;
      }
      return {
        schemaVersion: 2,
        roundId: "",
        runId: options.runId,
        durationUs,
        sampleHz,
        inputHz: Number.isFinite(meta.inputHz) ? Math.max(0, meta.inputHz) : 0,
        canvas: { ...options.canvas },
        coordinate: "normalized-top-left",
        timeUnit: "us",
        seed: options.seed,
        scriptId: options.scriptId ?? null,
        scriptHash: options.scriptHash ?? null,
        config,
        specs,
        columns: {
          tUs: Uint32Array.from(tUsList),
          x: Float32Array.from(xList),
          y: Float32Array.from(yList),
          flags: Uint8Array.from(flagsList),
        },
        targets,
        events,
        droppedSamples,
      };
    },
  };
}

/* ------------------------------------------------------------------ 共享校验 */

function fail(message: string): never {
  throw new Error(`RoundLog V2: ${message}`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

const isNonNegInt = (value: unknown): value is number =>
  isFiniteNumber(value) && Number.isInteger(value) && value >= 0;

const isNonNegFinite = (value: unknown): value is number =>
  isFiniteNumber(value) && value >= 0;

const ALLOWED_EVENTS: Record<string, true> = {
  spawn: true, hit: true, click: true, miss: true, pause: true, resume: true, focus: true, spawnerError: true,
};

function validateCanvas(raw: unknown): { width: number; height: number; dpr: number } {
  if (!isRecord(raw)) fail("canvas");
  const { width, height, dpr } = raw;
  if (!isFiniteNumber(width) || !isFiniteNumber(height) || !isFiniteNumber(dpr)
      || width <= 0 || height <= 0 || dpr <= 0) fail("canvas");
  return { width, height, dpr };
}

function validateSpecs(raw: unknown): TargetSpec[] {
  if (!Array.isArray(raw)) fail("specs");
  if (raw.length > 65536) fail("specs length");
  for (const spec of raw) {
    if (!isRecord(spec) || typeof spec.id !== "string") fail("spec entry");
  }
  return raw as TargetSpec[];
}

function validateConfig(raw: unknown): RoundLogConfig {
  if (!isRecord(raw) || !isRecord(raw.settings) || !isRecord(raw.training)
      || !isRecord(raw.spawner) || !isFiniteNumber(raw.durationMs) || raw.durationMs < 0) {
    fail("config");
  }
  return raw as unknown as RoundLogConfig;
}

function validateTargetRow(row: LogTargetRow, index: number, durationUs: number, specCount: number): void {
  if (!Number.isInteger(row.targetId) || row.targetId <= 0 || row.targetId > 0xffffffff) {
    fail(`target ${index} id`);
  }
  if (!Number.isInteger(row.spawnUs) || row.spawnUs < 0 || row.spawnUs > durationUs) {
    fail(`target ${index} spawnUs`);
  }
  if (!Number.isInteger(row.endUs) || row.endUs < row.spawnUs || row.endUs > durationUs) {
    fail(`target ${index} endUs`);
  }
  if (!Number.isFinite(row.x) || row.x < 0 || row.x > 1
      || !Number.isFinite(row.y) || row.y < 0 || row.y > 1) fail(`target ${index} coordinate`);
  if (!Number.isFinite(row.radiusPx) || row.radiusPx <= 0) fail(`target ${index} radiusPx`);
  if (!Number.isInteger(row.specId) || row.specId < 0 || row.specId > 0xffff || row.specId >= specCount) {
    fail(`target ${index} specId`);
  }
  if (row.endReason !== 1 && row.endReason !== 2 && row.endReason !== 3 && row.endReason !== 4) {
    fail(`target ${index} endReason`);
  }
}

function validateEvent(
  raw: unknown,
  index: number,
  durationUs: number,
  targetIds: Set<number>,
  previousUs: number,
): LogEventV2 {
  if (!isRecord(raw)) fail(`event ${index} is not an object`);
  const event = raw as Record<string, unknown>;
  if (!isNonNegInt(event.tUs) || event.tUs > durationUs) fail(`event ${index} tUs out of range`);
  if (event.tUs < previousUs) fail(`event ${index} time order`);
  if (typeof event.type !== "string" || !Object.hasOwn(ALLOWED_EVENTS, event.type)) fail(`event ${index} type`);
  const targetId = event.targetId;
  if (targetId !== undefined && targetId !== null
      && (!isNonNegInt(targetId) || targetId <= 0 || !targetIds.has(targetId))) {
    fail(`event ${index} targetId reference`);
  }
  for (const key of ["x", "y"] as const) {
    if (event[key] !== undefined
        && (!isFiniteNumber(event[key]) || event[key] < 0 || event[key] > 1)) fail(`event ${index} ${key}`);
  }
  if (event.rtUs !== undefined && !isNonNegFinite(event.rtUs)) fail(`event ${index} rtUs`);
  if (event.hit !== undefined && event.hit !== 0 && event.hit !== 1) fail(`event ${index} hit`);
  if (event.meta !== undefined) {
    if (!isRecord(event.meta)) fail(`event ${index} meta`);
    for (const [key, value] of Object.entries(event.meta)) {
      if (typeof value !== "string" && !isFiniteNumber(value)) fail(`event ${index} meta.${key}`);
    }
  }
  if (event.type === "click") {
    if (event.x === undefined || event.y === undefined || !("targetId" in event) || event.hit === undefined) {
      fail(`event ${index} click fields`);
    }
    if (event.hit === 1 && (targetId === null || targetId === undefined)) fail(`event ${index} click hit ref`);
    if (event.hit === 0 && targetId !== null) fail(`event ${index} click miss ref`);
  }
  if (event.type === "hit" && (targetId === null || targetId === undefined)) {
    fail(`event ${index} hit ref`);
  }
  return raw as unknown as LogEventV2;
}

/* ------------------------------------------------------------------ V2 编码 */

export function encodeRoundLog(log: RoundLogV2): ArrayBuffer {
  if (log.schemaVersion !== 2) fail("schemaVersion");
  if (log.coordinate !== "normalized-top-left" || log.timeUnit !== "us") fail("coordinate/timeUnit");
  if (!isNonNegInt(log.durationUs) || log.durationUs > MAX_LOG_DURATION_US) fail("durationUs");
  if (log.sampleHz !== 0 && log.sampleHz !== 60 && log.sampleHz !== 120) fail("sampleHz");
  if (!isNonNegFinite(log.inputHz)) fail("inputHz");
  if (typeof log.roundId !== "string") fail("roundId");
  if (typeof log.runId !== "string" || log.runId.length === 0) fail("runId");
  if (!isFiniteNumber(log.seed)) fail("seed");
  if (log.scriptId !== null && typeof log.scriptId !== "string") fail("scriptId");
  if (log.scriptHash !== null && typeof log.scriptHash !== "string") fail("scriptHash");
  const config = validateConfig(log.config);
  const specs = validateSpecs(log.specs);
  const canvas = validateCanvas(log.canvas);
  if (!isNonNegInt(log.droppedSamples)) fail("droppedSamples");

  const cols = log.columns;
  const n = cols.tUs.length;
  if (cols.x.length !== n || cols.y.length !== n || cols.flags.length !== n) fail("column lengths");
  for (let i = 0; i < n; i++) {
    const t = cols.tUs[i]!;
    if (!Number.isInteger(t) || t < 0 || t > log.durationUs) fail(`sample ${i} tUs`);
    if (i > 0 && t < cols.tUs[i - 1]!) fail(`sample ${i} time order`);
    for (const v of [cols.x[i]!, cols.y[i]!]) {
      if (!Number.isFinite(v) || v < -1e-6 || v > 1 + 1e-6) fail(`sample ${i} coordinate`);
    }
  }

  const targets = log.targets;
  const targetIds = new Set<number>();
  let prevId = 0;
  for (let i = 0; i < targets.length; i++) {
    const row = targets[i]!;
    validateTargetRow(row, i, log.durationUs, specs.length);
    if (row.targetId <= prevId) fail(`target ${i} id order`);
    prevId = row.targetId;
    targetIds.add(row.targetId);
  }

  const events = log.events;
  let prevEventUs = 0;
  for (let i = 0; i < events.length; i++) {
    validateEvent(events[i], i, log.durationUs, targetIds, prevEventUs);
    prevEventUs = events[i]!.tUs;
  }

  const eventBytes = new TextEncoder().encode(JSON.stringify(events));
  const header = {
    schemaVersion: 2,
    roundId: log.roundId,
    runId: log.runId,
    durationUs: log.durationUs,
    sampleHz: log.sampleHz,
    inputHz: log.inputHz,
    canvas,
    coordinate: log.coordinate,
    timeUnit: log.timeUnit,
    seed: log.seed,
    scriptId: log.scriptId,
    scriptHash: log.scriptHash,
    config,
    specs,
    sampleCount: n,
    targetCount: targets.length,
    eventBytes: eventBytes.byteLength,
    droppedSamples: log.droppedSamples,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const total = PREFIX_BYTES + headerBytes.byteLength + n * SAMPLE_BYTES
    + targets.length * TARGET_BYTES + eventBytes.byteLength;
  const buf = new ArrayBuffer(total);
  const bytes = new Uint8Array(buf);
  const view = new DataView(buf);
  bytes.set(MAGIC, 0);
  view.setUint16(4, VERSION, true);
  view.setUint32(6, headerBytes.byteLength, true);
  bytes.set(headerBytes, PREFIX_BYTES);

  let offset = PREFIX_BYTES + headerBytes.byteLength;
  for (let i = 0; i < n; i++) view.setUint32(offset + i * 4, cols.tUs[i]!, true);
  offset += n * 4;
  for (let i = 0; i < n; i++) view.setFloat32(offset + i * 4, cols.x[i]!, true);
  offset += n * 4;
  for (let i = 0; i < n; i++) view.setFloat32(offset + i * 4, cols.y[i]!, true);
  offset += n * 4;
  for (let i = 0; i < n; i++) view.setUint8(offset + i, cols.flags[i]! & 0xff);
  offset += n;

  const m = targets.length;
  for (let i = 0; i < m; i++) view.setUint32(offset + i * 4, targets[i]!.targetId, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setUint32(offset + i * 4, targets[i]!.spawnUs, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setUint32(offset + i * 4, targets[i]!.endUs, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setFloat32(offset + i * 4, targets[i]!.x, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setFloat32(offset + i * 4, targets[i]!.y, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setFloat32(offset + i * 4, targets[i]!.radiusPx, true);
  offset += m * 4;
  for (let i = 0; i < m; i++) view.setUint16(offset + i * 2, targets[i]!.specId, true);
  offset += m * 2;
  for (let i = 0; i < m; i++) view.setUint8(offset + i, targets[i]!.endReason);
  offset += m;

  bytes.set(eventBytes, offset);
  return buf;
}

/* ------------------------------------------------------------------ 解码 */

function decodeV1(buf: ArrayBuffer): RoundLogV1 {
  if (buf.byteLength < 4) throw new Error("RoundLog V1: truncated");
  const view = new DataView(buf);
  const headerLen = view.getUint32(0, true);
  if (headerLen < 2 || 4 + headerLen > buf.byteLength) throw new Error("RoundLog V1: truncated header");
  let header: unknown;
  try {
    header = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(buf, 4, headerLen)),
    );
  } catch {
    throw new Error("RoundLog V1: invalid header");
  }
  if (!isRecord(header) || header.schemaVersion !== 1) throw new Error("RoundLog: unknown version");
  if (typeof header.roundId !== "string") throw new Error("RoundLog V1: roundId");
  if (header.sampleHz !== 0 && header.sampleHz !== 60 && header.sampleHz !== 120) {
    throw new Error("RoundLog V1: sampleHz");
  }
  if (!isNonNegFinite(header.inputHz) || !isNonNegFinite(header.durationMs)) {
    throw new Error("RoundLog V1: timing");
  }
  if (!isNonNegInt(header.dropped) || !isNonNegInt(header.n)) throw new Error("RoundLog V1: counts");
  if (!Array.isArray(header.events)) throw new Error("RoundLog V1: events");
  const n = header.n;
  const expected = 4 + headerLen + n * 14;
  if (buf.byteLength < expected) throw new Error("RoundLog V1: truncated data");
  if (buf.byteLength > expected) throw new Error("RoundLog V1: trailing bytes");

  let offset = 4 + headerLen;
  const t = new Int32Array(n);
  const px = new Int16Array(n);
  const py = new Int16Array(n);
  const tx = new Int16Array(n);
  const ty = new Int16Array(n);
  const targetId = new Uint8Array(n);
  const flags = new Uint8Array(n);
  for (let i = 0; i < n; i++) t[i] = view.getInt32(offset + i * 4, true);
  offset += n * 4;
  for (let i = 0; i < n; i++) px[i] = view.getInt16(offset + i * 2, true);
  offset += n * 2;
  for (let i = 0; i < n; i++) py[i] = view.getInt16(offset + i * 2, true);
  offset += n * 2;
  for (let i = 0; i < n; i++) tx[i] = view.getInt16(offset + i * 2, true);
  offset += n * 2;
  for (let i = 0; i < n; i++) ty[i] = view.getInt16(offset + i * 2, true);
  offset += n * 2;
  for (let i = 0; i < n; i++) targetId[i] = view.getUint8(offset + i);
  offset += n;
  for (let i = 0; i < n; i++) flags[i] = view.getUint8(offset + i);

  return {
    schemaVersion: 1,
    roundId: header.roundId,
    sampleHz: header.sampleHz,
    inputHz: header.inputHz,
    durationMs: header.durationMs,
    columns: { t, px, py, tx, ty, targetId, flags },
    events: header.events as RoundLogV1["events"],
    dropped: header.dropped,
  };
}

function decodeV2(buf: ArrayBuffer): RoundLogV2 {
  const bytes = new Uint8Array(buf);
  if (bytes.byteLength < PREFIX_BYTES) fail("truncated prefix");
  const view = new DataView(buf);
  const headerLen = view.getUint32(6, true);
  if (headerLen < 2 || PREFIX_BYTES + headerLen > bytes.byteLength) fail("truncated header");
  let headerObj: unknown;
  try {
    headerObj = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(PREFIX_BYTES, PREFIX_BYTES + headerLen)),
    );
  } catch {
    fail("invalid header JSON");
  }
  if (!isRecord(headerObj) || headerObj.schemaVersion !== 2) fail("schemaVersion");
  const header = headerObj;
  if (typeof header.roundId !== "string") fail("roundId");
  if (typeof header.runId !== "string" || header.runId.length === 0) fail("runId");
  if (!isNonNegInt(header.durationUs) || header.durationUs > MAX_LOG_DURATION_US) fail("durationUs");
  if (header.sampleHz !== 0 && header.sampleHz !== 60 && header.sampleHz !== 120) fail("sampleHz");
  if (!isNonNegFinite(header.inputHz)) fail("inputHz");
  const canvas = validateCanvas(header.canvas);
  if (header.coordinate !== "normalized-top-left") fail("coordinate");
  if (header.timeUnit !== "us") fail("timeUnit");
  if (!isFiniteNumber(header.seed)) fail("seed");
  if (header.scriptId !== null && typeof header.scriptId !== "string") fail("scriptId");
  if (header.scriptHash !== null && typeof header.scriptHash !== "string") fail("scriptHash");
  const config = validateConfig(header.config);
  const specs = validateSpecs(header.specs);
  if (!isNonNegInt(header.sampleCount) || !isNonNegInt(header.targetCount)
      || !isNonNegInt(header.eventBytes) || !isNonNegInt(header.droppedSamples)) fail("counts");
  const durationUs = header.durationUs;
  const sampleCount = header.sampleCount;
  const targetCount = header.targetCount;
  const eventBytes = header.eventBytes;
  const dataStart = PREFIX_BYTES + headerLen;
  const expected = dataStart + sampleCount * SAMPLE_BYTES + targetCount * TARGET_BYTES + eventBytes;
  if (bytes.byteLength < expected) fail("truncated data");
  if (bytes.byteLength > expected) fail("trailing bytes");

  let offset = dataStart;
  const tUs = new Uint32Array(sampleCount);
  const x = new Float32Array(sampleCount);
  const y = new Float32Array(sampleCount);
  const flags = new Uint8Array(sampleCount);
  for (let i = 0; i < sampleCount; i++) tUs[i] = view.getUint32(offset + i * 4, true);
  offset += sampleCount * 4;
  for (let i = 0; i < sampleCount; i++) x[i] = view.getFloat32(offset + i * 4, true);
  offset += sampleCount * 4;
  for (let i = 0; i < sampleCount; i++) y[i] = view.getFloat32(offset + i * 4, true);
  offset += sampleCount * 4;
  for (let i = 0; i < sampleCount; i++) flags[i] = view.getUint8(offset + i);
  offset += sampleCount;
  for (let i = 0; i < sampleCount; i++) {
    if (tUs[i]! > durationUs) fail(`sample ${i} tUs`);
    if (i > 0 && tUs[i]! < tUs[i - 1]!) fail(`sample ${i} time order`);
    if (!Number.isFinite(x[i]) || x[i]! < 0 || x[i]! > 1
        || !Number.isFinite(y[i]) || y[i]! < 0 || y[i]! > 1) fail(`sample ${i} coordinate`);
  }

  const ids = new Uint32Array(targetCount);
  const spawns = new Uint32Array(targetCount);
  const ends = new Uint32Array(targetCount);
  const tx = new Float32Array(targetCount);
  const ty = new Float32Array(targetCount);
  const radii = new Float32Array(targetCount);
  const specIds = new Uint16Array(targetCount);
  const reasons = new Uint8Array(targetCount);
  for (let i = 0; i < targetCount; i++) ids[i] = view.getUint32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) spawns[i] = view.getUint32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) ends[i] = view.getUint32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) tx[i] = view.getFloat32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) ty[i] = view.getFloat32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) radii[i] = view.getFloat32(offset + i * 4, true);
  offset += targetCount * 4;
  for (let i = 0; i < targetCount; i++) specIds[i] = view.getUint16(offset + i * 2, true);
  offset += targetCount * 2;
  for (let i = 0; i < targetCount; i++) reasons[i] = view.getUint8(offset + i);
  offset += targetCount;

  const targets: LogTargetRow[] = [];
  const targetIds = new Set<number>();
  let prevTargetId = 0;
  for (let i = 0; i < targetCount; i++) {
    const row: LogTargetRow = {
      targetId: ids[i]!,
      spawnUs: spawns[i]!,
      endUs: ends[i]!,
      x: tx[i]!,
      y: ty[i]!,
      radiusPx: radii[i]!,
      specId: specIds[i]!,
      endReason: reasons[i]! as TargetEndReason,
    };
    validateTargetRow(row, i, durationUs, specs.length);
    if (row.targetId <= prevTargetId) fail(`target ${i} id order`);
    prevTargetId = row.targetId;
    targetIds.add(row.targetId);
    targets.push(row);
  }

  let events: LogEventV2[];
  try {
    // decoded below; throw paths are no-return
    const parsed = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(offset, offset + eventBytes)),
    );
    if (!Array.isArray(parsed)) fail("events array");
    let prevEventUs = 0;
    events = (parsed as unknown[]).map((raw, i) => {
      const event = validateEvent(raw, i, durationUs, targetIds, prevEventUs);
      prevEventUs = event.tUs;
      return event;
    });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("RoundLog V2:")) throw error;
    throw new Error("RoundLog V2: events JSON");
  }

  return {
    schemaVersion: 2,
    roundId: header.roundId,
    runId: header.runId,
    durationUs,
    sampleHz: header.sampleHz,
    inputHz: header.inputHz,
    canvas,
    coordinate: "normalized-top-left",
    timeUnit: "us",
    seed: header.seed,
    scriptId: header.scriptId as string | null,
    scriptHash: header.scriptHash as string | null,
    config,
    specs,
    columns: { tUs, x, y, flags },
    targets,
    events,
    droppedSamples: header.droppedSamples,
  };
}

/** 解码 V1 旧格式或 V2 当前格式；拒绝截断、尾随垃圾与未知版本。 */
export function decodeRoundLog(buf: ArrayBuffer): RoundLog {
  if (buf.byteLength >= PREFIX_BYTES) {
    const bytes = new Uint8Array(buf);
    if (MAGIC.every((byte, index) => bytes[index] === byte)) {
      const version = new DataView(buf).getUint16(4, true);
      if (version !== VERSION) throw new Error(`RoundLog: unknown version ${version}`);
      return decodeV2(buf);
    }
  }
  return decodeV1(buf);
}
