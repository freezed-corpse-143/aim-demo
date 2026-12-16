import { describe, expect, it } from "vitest";
import {
  createLogRecorder,
  decodeRoundLog,
  encodeRoundLog,
  snapshotLogSettings,
  type LogRecorderOptions,
} from "../../src/app/log";
import { spawnerFromParams } from "../../src/app/round";
import type { LogEventV2, RoundLogV2, Settings } from "../../src/model/types";
import { defaultSettings, defaultTarget, defaultTraining } from "../../src/store/migrations";

const settings = (): Settings => defaultSettings();

function options(over: Partial<LogRecorderOptions> = {}): LogRecorderOptions {
  const s = settings();
  const training = defaultTraining();
  const spawner = spawnerFromParams(training, 42);
  return {
    runId: "run-test",
    canvas: { width: 800, height: 600, dpr: 1 },
    seed: 42,
    config: {
      settings: snapshotLogSettings(s),
      training,
      spawner,
      durationMs: 1000,
      countdownMs: 0,
    },
    specs: spawner.targets,
    ...over,
  };
}

function sampleLog(): RoundLogV2 {
  const rec = createLogRecorder(60, options());
  rec.spawnTarget({ targetId: 1, specId: 0, tMs: 0, x: 0.25, y: 0.5, radiusPx: 20 });
  rec.event({ tUs: 0, type: "spawn", targetId: 1, x: 0.25, y: 0.5 });
  rec.event({ tUs: 0, type: "click", targetId: 1, hit: 1, x: 0.5, y: 0.5 });
  rec.event({
    tUs: 0, type: "hit", targetId: 1, x: 0.5, y: 0.5, rtUs: 120_000,
    meta: { audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0 },
  });
  rec.sample(0, 0.5, 0.5, 0);
  rec.sample(16.7, 0.625, 0.5, 2);
  rec.dropSamples(3);
  rec.endTarget(1, 16.7, 1);
  return { ...rec.finish({ durationMs: 1000, inputHz: 108 }), roundId: "r1" };
}

function headerOf(buf: ArrayBuffer): { headerLen: number; header: Record<string, unknown> } {
  const headerLen = new DataView(buf).getUint32(6, true);
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 10, headerLen))) as Record<string, unknown>;
  return { headerLen, header };
}

describe("createLogRecorder", () => {
  it("记录归一化采样、全部靶点生命周期、事件与丢样计数", () => {
    const log = sampleLog();
    expect(log.schemaVersion).toBe(2);
    expect(log.sampleHz).toBe(60);
    expect(log.columns.tUs).toEqual(Uint32Array.from([0, 16_700]));
    expect([...log.columns.x]).toEqual([0.5, 0.625]);
    expect([...log.columns.y]).toEqual([0.5, 0.5]);
    expect(log.columns.flags).toEqual(Uint8Array.from([0, 2]));
    expect(log.targets).toEqual([{
      targetId: 1, spawnUs: 0, endUs: 16_700, x: 0.25, y: 0.5, radiusPx: 20, specId: 0, endReason: 1,
    }]);
    expect(log.droppedSamples).toBe(3);
    expect(log.events.map((event) => event.type)).toEqual(["spawn", "click", "hit"]);
  });

  it("sampleHz=0 时不采样但仍保留事件", () => {
    const rec = createLogRecorder(0, options());
    rec.event({ tUs: 5000, type: "pause" });
    rec.sample(5, 0.1, 0.2, 1);
    rec.dropSamples(2);
    const log = { ...rec.finish({ durationMs: 10, inputHz: 0 }), roundId: "1-x" };
    expect(log.columns.tUs).toHaveLength(0);
    expect(log.droppedSamples).toBe(0);
    expect(log.events).toHaveLength(1);
    expect(decodeRoundLog(encodeRoundLog(log))).toMatchObject({ schemaVersion: 2, events: log.events });
  });

  it("设置快照只保留白名单字段", () => {
    const dirty = {
      ...settings(),
      preferences: { ...settings().preferences!, extraLegacy: "secret-token", scriptSource: "os.exit()" },
      unknownTopLevel: "x",
    } as unknown as Settings;
    const snap = snapshotLogSettings(dirty);
    expect(JSON.stringify(snap)).not.toContain("extraLegacy");
    expect(JSON.stringify(snap)).not.toContain("scriptSource");
    expect(JSON.stringify(snap)).not.toContain("unknownTopLevel");
    expect((snap.preferences as unknown as Record<string, unknown>).extraLegacy).toBeUndefined();
  });
});

describe("V2 encode / decode", () => {
  it("列连续布局、头字段与二进制往返", () => {
    const log = sampleLog();
    const buf = encodeRoundLog(log);
    const view = new DataView(buf);
    expect(new Uint8Array(buf, 0, 4)).toEqual(new Uint8Array([0x41, 0x49, 0x4d, 0x4c]));
    expect(view.getUint16(4, true)).toBe(2);
    const { headerLen, header } = headerOf(buf);
    expect(header).toMatchObject({
      schemaVersion: 2, roundId: "r1", runId: "run-test", durationUs: 1_000_000,
      sampleHz: 60, inputHz: 108, canvas: { width: 800, height: 600, dpr: 1 },
      coordinate: "normalized-top-left", timeUnit: "us", seed: 42,
      scriptId: null, scriptHash: null, sampleCount: 2, targetCount: 1, droppedSamples: 3,
    });
    const eventBytes = header.eventBytes as number;
    expect(buf.byteLength).toBe(10 + headerLen + 2 * 13 + 1 * 27 + eventBytes);

    const start = 10 + headerLen;
    // 采样按列连续：tUs[0..1]、x[0..1]、y[0..1]、flags[0..1]。
    expect(view.getUint32(start, true)).toBe(0);
    expect(view.getUint32(start + 4, true)).toBe(16_700);
    expect(view.getFloat32(start + 8, true)).toBeCloseTo(0.5, 6);
    expect(view.getFloat32(start + 12, true)).toBeCloseTo(0.625, 6);
    expect(view.getUint8(start + 24)).toBe(0);
    expect(view.getUint8(start + 25)).toBe(2);
    // 靶点按列连续：id、spawnUs、endUs、x、y、radiusPx、specId、endReason。
    const tStart = start + 2 * 13;
    expect(view.getUint32(tStart, true)).toBe(1);
    expect(view.getUint32(tStart + 4, true)).toBe(0);
    expect(view.getUint32(tStart + 8, true)).toBe(16_700);
    expect(view.getFloat32(tStart + 12, true)).toBeCloseTo(0.25, 6);
    expect(view.getFloat32(tStart + 16, true)).toBeCloseTo(0.5, 6);
    expect(view.getFloat32(tStart + 20, true)).toBe(20);
    expect(view.getUint16(tStart + 24, true)).toBe(0);
    expect(view.getUint8(tStart + 26)).toBe(1);

    const decoded = decodeRoundLog(buf);
    expect(decoded.schemaVersion).toBe(2);
    if (decoded.schemaVersion !== 2) return;
    expect(decoded.roundId).toBe("r1");
    expect(decoded.runId).toBe("run-test");
    expect(decoded.durationUs).toBe(1_000_000);
    expect(decoded.inputHz).toBe(108);
    expect(decoded.seed).toBe(42);
    expect(decoded.columns.tUs).toEqual(log.columns.tUs);
    expect([...decoded.columns.x]).toEqual([...log.columns.x]);
    expect([...decoded.columns.y]).toEqual([...log.columns.y]);
    expect(decoded.columns.flags).toEqual(log.columns.flags);
    expect(decoded.targets).toEqual(log.targets);
    expect(decoded.events).toEqual(log.events);
    expect(decoded.config).toEqual(log.config);
    expect(decoded.specs).toEqual(log.specs);
    expect(decoded.droppedSamples).toBe(3);
  });

  it("宽画布与 >255 靶点 ID 不被截断", () => {
    const rec = createLogRecorder(60, options({ canvas: { width: 8000, height: 5000, dpr: 1 } }));
    rec.spawnTarget({ targetId: 300, specId: 0, tMs: 0, x: 0.999, y: 0.001, radiusPx: 24 });
    rec.endTarget(300, 100, 4);
    rec.event({ tUs: 0, type: "click", targetId: null, hit: 0, x: 0.998, y: 0.002 });
    const log = { ...rec.finish({ durationMs: 200, inputHz: 0 }), roundId: "wide" };
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.schemaVersion).toBe(2);
    if (decoded.schemaVersion !== 2) return;
    expect(decoded.canvas).toMatchObject({ width: 8000, height: 5000 });
    expect(decoded.targets[0]?.targetId).toBe(300);
    expect(decoded.targets[0]?.x).toBeCloseTo(0.999, 5);
    expect(decoded.targets[0]?.y).toBeCloseTo(0.001, 5);
    expect(decoded.events[0]).toMatchObject({ targetId: null, hit: 0 });
    expect(decoded.events[0]?.x).toBeCloseTo(0.998, 5);
    expect(decoded.events[0]?.y).toBeCloseTo(0.002, 5);
  });

  it("hit.meta 的 boost 与旧回声字段随 JSON 往返保留", () => {
    const boost: NonNullable<LogEventV2["meta"]> = {
      audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
    };
    const legacyEcho: NonNullable<LogEventV2["meta"]> = {
      audio: "echo", gain: 0.24, offsetMs: 496, beatMs: 500, durationMs: 120,
      echoBase: 0.48, chosenType: "weak", candidateCount: 2, peak: 0.05, rms: 0.03,
      boost: 4, playheadMs: 620, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 120,
      outputPeakEstimate: 0.04, analysisBpm: 120.5, beatCount: 12, beatCached: 1,
      syncDriftMs: 12.5, syncRestarts: 2, musicGain: 0.48, masterVolume: 0.8, musicVolume: 0.6,
      hitVolume: 1, muted: 0, hitMuted: 0, musicMuted: 0, contextState: "running",
      sampleRate: 48000, baseLatencyMs: 10, outputLatencyMs: 40, hasSource: 1,
    };
    // 用无靶点引用的事件携带 meta，验证旧回声/新增强字段原样往返。
    const base = createLogRecorder(60, options());
    base.event({ tUs: 100, type: "pause", meta: boost });
    base.event({ tUs: 200, type: "resume", meta: legacyEcho });
    const log = { ...base.finish({ durationMs: 1000, inputHz: 0 }), roundId: "meta" };
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.events[0]?.meta).toEqual(boost);
    expect(decoded.events[1]?.meta).toEqual(legacyEcho);
  });

  it("空日志也能往返", () => {
    const rec = createLogRecorder(120, options());
    const log = { ...rec.finish({ durationMs: 0, inputHz: 0 }), roundId: "empty" };
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.schemaVersion).toBe(2);
    if (decoded.schemaVersion !== 2) return;
    expect(decoded.columns.tUs).toHaveLength(0);
    expect(decoded.targets).toHaveLength(0);
    expect(decoded.events).toEqual([]);
  });

  it("拒绝截断、尾随垃圾、未知版本、越界与无效引用", () => {
    const buf = encodeRoundLog(sampleLog());
    const bytes = new Uint8Array(buf);
    const copy = (size: number): ArrayBuffer => {
      const out = new Uint8Array(size);
      out.set(bytes.subarray(0, Math.min(size, bytes.byteLength)));
      return out.buffer;
    };
    expect(() => decodeRoundLog(copy(bytes.byteLength - 1))).toThrow();
    expect(() => decodeRoundLog(copy(bytes.byteLength + 1))).toThrow();
    const version = copy(bytes.byteLength);
    new DataView(version).setUint16(4, 3, true);
    expect(() => decodeRoundLog(version)).toThrow(/unknown version/);

    const { headerLen, header } = headerOf(buf);
    const start = 10 + headerLen;
    const badCoord = copy(bytes.byteLength);
    new DataView(badCoord).setFloat32(start + 8, 2, true);
    expect(() => decodeRoundLog(badCoord)).toThrow(/coordinate/);

    const badOrder = copy(bytes.byteLength);
    const orderView = new DataView(badOrder);
    orderView.setUint32(start, 20_000, true);
    orderView.setUint32(start + 4, 100, true);
    expect(() => decodeRoundLog(badOrder)).toThrow(/time order/);

    const badRef = copy(bytes.byteLength);
    const targetSection = start + 2 * 13;
    const eventStart = targetSection + 1 * 27;
    const eventText = new TextDecoder().decode(new Uint8Array(badRef, eventStart, header.eventBytes as number));
    expect(eventText).toContain('"targetId":1');
    new Uint8Array(badRef, eventStart, header.eventBytes as number).set(
      new TextEncoder().encode(eventText.replace('"targetId":1', '"targetId":9')),
    );
    expect(() => decodeRoundLog(badRef)).toThrow(/targetId reference/);

    const badEncoding = sampleLog();
    badEncoding.targets[0] = { ...badEncoding.targets[0]!, specId: 99 };
    expect(() => encodeRoundLog(badEncoding)).toThrow(/specId/);
  });
});

/* 真实旧 V1 布局（4 B 头长 + 头 JSON + 7 个连续列：t/px/py/tx/ty/targetId/flags）。
   n=3、distinct 坐标/时间/flags；事件含旧 echo 与 boost 诊断字段。 */
const V1_FIXTURE =
  "CAIAAHsic2NoZW1hVmVyc2lvbiI6MSwicm91bmRJZCI6InYxLXJvdW5kIiwic2FtcGxlSHoiOjYwLCJpbnB1dEh6IjoxMDgsImR1cmF0aW9uTXMiOjEwMDAsImRyb3BwZWQiOjIsIm4iOjMsImV2ZW50cyI6W3sidCI6MCwidHlwZSI6InNwYXduIiwidGFyZ2V0SWQiOiJ0MSIsIngiOjAuMjUsInkiOjAuNX0seyJ0IjoxNi43LCJ0eXBlIjoiY2xpY2siLCJ4IjowLjUsInkiOjAuNSwibWV0YSI6eyJoaXQiOjF9fSx7InQiOjE2LjcsInR5cGUiOiJoaXQiLCJ0YXJnZXRJZCI6InQxIiwieCI6MC41LCJ5IjowLjUsInJ0TXMiOjEyMCwibWV0YSI6eyJhdWRpbyI6ImVjaG8iLCJnYWluIjowLjI0LCJiZWF0TXMiOjUwMCwiY2hvc2VuVHlwZSI6InN0cm9uZyIsInN5bmNEcmlmdE1zIjoxLjV9fSx7InQiOjEwMCwidHlwZSI6ImhpdCIsInRhcmdldElkIjoidDEiLCJtZXRhIjp7ImF1ZGlvIjoiYm9vc3QiLCJnYWluIjowLjcyLCJib29zdCI6MS41LCJib29zdERiIjo2LCJkdXJhdGlvbk1zIjoxNTAsImJvb3N0Q2xpcHBlZCI6MH19XX0AAAAAEQAAAPoAAABRACAD+/+iAEAGBwD//8AD/////+AG//8AAwAAAgQ=";

function fromBase64(text: string): ArrayBuffer {
  const raw = atob(text);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

describe("V1 legacy decode", () => {
  it("按旧列布局解析 2+ 样本且不补造靶点或精度", () => {
    const buf = fromBase64(V1_FIXTURE);
    const decoded = decodeRoundLog(buf);
    expect(decoded.schemaVersion).toBe(1);
    if (decoded.schemaVersion !== 1) return;
    expect(decoded.roundId).toBe("v1-round");
    expect(decoded.sampleHz).toBe(60);
    expect(decoded.inputHz).toBe(108);
    expect(decoded.durationMs).toBe(1000);
    expect(decoded.dropped).toBe(2);
    expect([...decoded.columns.t]).toEqual([0, 17, 250]);
    expect([...decoded.columns.px]).toEqual([81, 800, -5]);
    expect([...decoded.columns.py]).toEqual([162, 1600, 7]);
    expect([...decoded.columns.tx]).toEqual([-1, 960, -1]);
    expect([...decoded.columns.ty]).toEqual([-1, 1760, -1]);
    expect([...decoded.columns.targetId]).toEqual([0, 3, 0]);
    expect([...decoded.columns.flags]).toEqual([0, 2, 4]);
    expect("targets" in decoded).toBe(false);
    expect(decoded.events).toHaveLength(4);
    expect(decoded.events[2]?.meta).toEqual({
      audio: "echo", gain: 0.24, beatMs: 500, chosenType: "strong", syncDriftMs: 1.5,
    });
    expect(decoded.events[3]?.meta).toEqual({
      audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
    });
  });

  it("旧格式同样拒绝截断、尾随垃圾与未知 schema", () => {
    const buf = fromBase64(V1_FIXTURE);
    expect(() => decodeRoundLog(buf.slice(0, buf.byteLength - 1))).toThrow(/truncated/);
    const trailing = new Uint8Array(buf.byteLength + 1);
    trailing.set(new Uint8Array(buf));
    expect(() => decodeRoundLog(trailing.buffer)).toThrow(/trailing/);
    const unknown = new Uint8Array(buf);
    const text = new TextDecoder().decode(unknown.subarray(4, 4 + new DataView(buf).getUint32(0, true)));
    const patched = new Uint8Array(unknown);
    patched.set(new TextEncoder().encode(text.replace('"schemaVersion":1', '"schemaVersion":9')), 4);
    expect(() => decodeRoundLog(patched.buffer)).toThrow(/unknown version/);
  });
});
