import { describe, expect, it } from "vitest";
import { createLogRecorder, decodeRoundLog, encodeRoundLog } from "../../src/app/log";
import type { LogEvent } from "../../src/model/types";

function sampleLog() {
  const recorder = createLogRecorder(60);
  recorder.event({ t: 0, type: "spawn", targetId: "t1", x: 0.5, y: 0.5 });
  recorder.sample(0, 10.1, 20.2, null);
  recorder.sample(16.7, 100, 200, { id: 3, x: 120, y: 220 }, 2);
  recorder.event({ t: 16.7, type: "hit", targetId: "t1", rtMs: 320 });
  return recorder.finish({ durationMs: 1000, inputHz: 108 });
}

describe("createLogRecorder", () => {
  it("按 1/8 px 量化并编码目标/标志", () => {
    const log = sampleLog();
    expect(log.sampleHz).toBe(60);
    expect(log.columns.t).toEqual(Int32Array.from([0, 17]));
    expect(log.columns.px).toEqual(Int16Array.from([81, 800]));
    expect(log.columns.py).toEqual(Int16Array.from([162, 1600]));
    // 无目标时 tx/ty = -1，targetId = 0。
    expect(log.columns.tx).toEqual(Int16Array.from([-1, 960]));
    expect(log.columns.ty).toEqual(Int16Array.from([-1, 1760]));
    expect(log.columns.targetId).toEqual(Uint8Array.from([0, 3]));
    expect(log.columns.flags).toEqual(Uint8Array.from([0, 2]));
  });

  it("sampleHz=0 时不采样但仍保留事件", () => {
    const recorder = createLogRecorder(0);
    recorder.event({ t: 5, type: "pause" });
    recorder.sample(5, 1, 2, null);
    const log = recorder.finish({ durationMs: 10, inputHz: 0 });
    expect(log.columns.t).toHaveLength(0);
    expect(log.events).toHaveLength(1);
  });
});

describe("encodeRoundLog / decodeRoundLog", () => {
  it("二进制往返保持列与事件", () => {
    const log = { ...sampleLog(), roundId: "123-abcd" };
    const buf = encodeRoundLog(log);
    const headerLen = new DataView(buf).getUint32(0, true);
    // 4 B 头长 + JSON 头 + 2 样本 × 14 B
    expect(buf.byteLength).toBe(4 + headerLen + 2 * 14);
    const decoded = decodeRoundLog(buf);

    expect(decoded.roundId).toBe("123-abcd");
    expect(decoded.sampleHz).toBe(60);
    expect(decoded.inputHz).toBe(108);
    expect(decoded.durationMs).toBe(1000);
    expect(decoded.columns.t).toEqual(log.columns.t);
    expect(decoded.columns.px).toEqual(log.columns.px);
    expect(decoded.columns.py).toEqual(log.columns.py);
    expect(decoded.columns.tx).toEqual(log.columns.tx);
    expect(decoded.columns.ty).toEqual(log.columns.ty);
    expect(decoded.columns.targetId).toEqual(log.columns.targetId);
    expect(decoded.columns.flags).toEqual(log.columns.flags);
    expect(decoded.events).toEqual(log.events);
  });

  it("hit.meta 的 boost 字段随 JSON 头往返保留", () => {
    const recorder = createLogRecorder(60);
    const meta: NonNullable<LogEvent["meta"]> = {
      audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
    };
    recorder.event({ t: 100, type: "hit", targetId: "t1", x: 0.5, y: 0.5, rtMs: 120, meta });
    const log = { ...recorder.finish({ durationMs: 1000, inputHz: 0 }), roundId: "boost" };
    expect(decodeRoundLog(encodeRoundLog(log)).events[0]?.meta).toEqual(meta);
  });
  it("空日志也能往返", () => {
    const recorder = createLogRecorder(120);
    const log = { ...recorder.finish({ durationMs: 0, inputHz: 0 }), roundId: "1-x" };
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.columns.t).toHaveLength(0);
    expect(decoded.events).toEqual([] as LogEvent[]);
  });

  it("hit.meta 的回声、混音与上下文诊断字段随 JSON 头往返保留", () => {
    const recorder = createLogRecorder(60);
    const meta: NonNullable<LogEvent["meta"]> = {
      audio: "echo",
      gain: 0.24,
      offsetMs: 496,
      beatMs: 500,
      durationMs: 120,
      echoBase: 0.48,
      chosenType: "weak",
      candidateCount: 2,
      peak: 0.05,
      rms: 0.03,
      boost: 4,
      playheadMs: 620,
      playedStartMs: 0,
      chosenOccurrenceMs: 500,
      chosenAgeMs: 120,
      outputPeakEstimate: 0.04,
      analysisBpm: 120.5,
      beatCount: 12,
      beatCached: 1,
      syncDriftMs: 12.5,
      syncRestarts: 2,
      musicGain: 0.48,
      masterVolume: 0.8,
      musicVolume: 0.6,
      hitVolume: 1,
      muted: 0,
      hitMuted: 0,
      musicMuted: 0,
      contextState: "running",
      sampleRate: 48000,
      baseLatencyMs: 10,
      outputLatencyMs: 40,
      hasSource: 1,
    };
    recorder.event({ t: 100, type: "hit", targetId: "t1", x: 0.5, y: 0.5, rtMs: 120, meta });
    const log = { ...recorder.finish({ durationMs: 1000, inputHz: 0 }), roundId: "diag" };
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.events).toEqual(log.events);
    expect(decoded.events[0]?.meta).toEqual(meta);
  });
});
