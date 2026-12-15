import { describe, expect, it } from "vitest";
import {
  createRecordingController,
  formatRecordingDuration,
  formatRecordingSize,
  MAX_RECORDING_MS,
  pickRecordingMime,
  RECORDING_MIME_CANDIDATES,
  RECORDING_NOTICES,
  recordingFileName,
  type CaptureCanvas,
  type MediaStreamCtor,
  type RecorderCtor,
  type RecorderLike,
  type RecordingAudioSource,
  type RecordingDeps,
} from "../../src/audio/recording";

interface FakeTrack {
  kind: "video" | "audio";
  stopped: boolean;
  stop(): void;
}

function makeTrack(kind: "video" | "audio"): FakeTrack {
  const track: FakeTrack = {
    kind,
    stopped: false,
    stop() { track.stopped = true; },
  };
  return track;
}

class FakeStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = []) {
    this.tracks = tracks;
  }
  getTracks(): FakeTrack[] { return this.tracks; }
  getVideoTracks(): FakeTrack[] { return this.tracks.filter((track) => track.kind === "video"); }
  getAudioTracks(): FakeTrack[] { return this.tracks.filter((track) => track.kind === "audio"); }
}

class ManualTimers {
  now = 0;
  private nextId = 1;
  private tasks = new Map<number, { fn: () => void; at: number }>();

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.nextId++;
    this.tasks.set(id, { fn, at: this.now + Math.max(0, ms) });
    return id;
  };

  clearTimeout = (id: number): void => {
    this.tasks.delete(id);
  };

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let nextEntry: { id: number; task: { fn: () => void; at: number } } | null = null;
      for (const [id, task] of this.tasks) {
        if (task.at > target) continue;
        if (!nextEntry || task.at < nextEntry.task.at) nextEntry = { id, task };
      }
      if (!nextEntry) break;
      this.tasks.delete(nextEntry.id);
      this.now = nextEntry.task.at;
      nextEntry.task.fn();
    }
    this.now = target;
  }

  get pending(): number {
    return this.tasks.size;
  }
}

class FakeRecorder implements RecorderLike {
  static supported: string[] = ["video/webm;codecs=vp9,opus"];

  state = "inactive";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  started = false;
  paused = false;
  resumed = false;
  stopCalls = 0;

  constructor(public stream: unknown, public options?: { mimeType?: string }) {}

  start(): void {
    this.started = true;
    this.state = "recording";
  }
  stop(): void {
    this.stopCalls++;
    this.state = "inactive";
  }
  pause(): void {
    this.paused = true;
    this.state = "paused";
  }
  resume(): void {
    this.paused = false;
    this.resumed = true;
    this.state = "recording";
  }
  emitData(data: Blob): void {
    this.ondataavailable?.({ data });
  }
  emitStop(): void {
    this.onstop?.();
  }
  emitError(): void {
    this.onerror?.(new Error("boom"));
  }
}

function harness(overrides: RecordingDeps = {}) {
  const timers = new ManualTimers();
  const recorders: FakeRecorder[] = [];
  const urls: string[] = [];
  const revoked: string[] = [];
  const videoTrack = makeTrack("video");
  const audioTrack = makeTrack("audio");
  const videoStream = new FakeStream([videoTrack]);
  let captureCalls = 0;

  class TestRecorder extends FakeRecorder {
    constructor(stream: unknown, options?: { mimeType?: string }) {
      super(stream, options);
      recorders.push(this);
    }
  }

  const audio: RecordingAudioSource & { created: number; released: number } = {
    created: 0,
    released: 0,
    createRecordingTrack() {
      audio.created++;
      return audioTrack as unknown as MediaStreamTrack;
    },
    stopRecordingCapture() {
      audio.released++;
      audioTrack.stop();
    },
  };

  const canvas: CaptureCanvas = {
    captureStream(frameRate?: number) {
      captureCalls++;
      expect(frameRate).toBe(60);
      return videoStream as unknown as MediaStream;
    },
  };

  const supported = new Set(
    overrides.isTypeSupported ? RECORDING_MIME_CANDIDATES.filter((mime) => overrides.isTypeSupported!(mime))
      : ["video/webm;codecs=vp9,opus"],
  );
  FakeRecorder.supported = [...supported];

  const deps: RecordingDeps = {
    MediaRecorder: TestRecorder as unknown as RecorderCtor,
    MediaStream: FakeStream as unknown as MediaStreamCtor,
    isTypeSupported: (mime) => supported.has(mime),
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    createObjectURL: (blob) => {
      const url = `blob:test-${urls.length + 1}-${blob.size}`;
      urls.push(url);
      return url;
    },
    revokeObjectURL: (url) => revoked.push(url),
    now: () => timers.now,
    dateNow: () => new Date(2026, 0, 2, 3, 4, 5),
    ...overrides,
  };
  const controller = createRecordingController(deps);
  return {
    controller, timers, recorders, urls, revoked, videoTrack, audioTrack,
    videoStream, canvas, audio,
    get captureCalls() { return captureCalls; },
  };
}

describe("recording helpers", () => {
  it("按候选顺序选择 MIME，mp4 才用 mp4 扩展名", () => {
    expect(RECORDING_MIME_CANDIDATES).toEqual([
      "video/webm;codecs=vp9,opus",
      "video/webm;codecs=vp8,opus",
      "video/webm",
      "video/mp4",
    ]);
    expect(pickRecordingMime((mime) => mime === "video/webm;codecs=vp8,opus"))
      .toEqual({ mimeType: "video/webm;codecs=vp8,opus", extension: "webm" });
    expect(pickRecordingMime((mime) => mime === "video/mp4"))
      .toEqual({ mimeType: "video/mp4", extension: "mp4" });
    expect(pickRecordingMime((mime) => mime === "video/webm" || mime === "video/mp4"))
      .toEqual({ mimeType: "video/webm", extension: "webm" });
    expect(pickRecordingMime(() => false)).toEqual({ mimeType: "", extension: "webm" });
    expect(pickRecordingMime()).toEqual({ mimeType: "video/webm;codecs=vp9,opus", extension: "webm" });
  });

  it("文件名按本地时间格式化，大小与时长有稳定展示", () => {
    const date = new Date(2026, 0, 2, 3, 4, 5);
    expect(recordingFileName(date)).toBe("aim-recording-20260102-030405.webm");
    expect(recordingFileName(date, "mp4")).toBe("aim-recording-20260102-030405.mp4");
    expect(formatRecordingSize(0)).toBe("0 B");
    expect(formatRecordingSize(512)).toBe("512 B");
    expect(formatRecordingSize(1536)).toBe("1.5 KB");
    expect(formatRecordingSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatRecordingDuration(0)).toBe("0:00");
    expect(formatRecordingDuration(65_400)).toBe("1:05");
    expect(formatRecordingDuration(MAX_RECORDING_MS)).toBe("5:00");
  });
});

describe("createRecordingController", () => {
  it("默认关闭时不做任何工作", async () => {
    const h = harness();
    h.controller.start({ enabled: false, canvas: h.canvas, audio: h.audio });
    expect(h.captureCalls).toBe(0);
    expect(h.recorders).toHaveLength(0);
    expect(h.controller.isActive()).toBe(false);
    expect(h.controller.current()).toBeNull();
    await expect(h.controller.stop()).resolves.toBeNull();
    expect(h.audio.created).toBe(0);
  });

  it("首次 playing 帧开始，暂停/恢复不计入时长，停止后产出可下载结果并释放资源", async () => {
    const h = harness();
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    expect(h.recorders).toHaveLength(1);
    const rec = h.recorders[0]!;
    expect(rec.started).toBe(true);
    expect(rec.options?.mimeType).toBe("video/webm;codecs=vp9,opus");
    const stream = rec.stream as FakeStream;
    expect(stream.tracks).toHaveLength(2);
    expect(stream.tracks.map((track) => track.kind)).toEqual(["video", "audio"]);
    expect(h.audio.created).toBe(1);
    expect(h.controller.isActive()).toBe(true);

    // 同一局重复 start 不应重启录制。
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    expect(h.recorders).toHaveLength(1);

    h.timers.advance(1000);
    h.controller.pause();
    expect(rec.paused).toBe(true);
    h.timers.advance(5000);
    h.controller.resume();
    expect(rec.resumed).toBe(true);
    h.timers.advance(500);

    const pending = h.controller.stop();
    const chunk = new Blob(["abc"], { type: "video/webm" });
    rec.emitData(chunk);
    rec.emitStop();
    const result = await pending;
    expect(result).toMatchObject({
      status: "ready",
      fileName: "aim-recording-20260102-030405.webm",
      size: 3,
      mimeType: "video/webm",
      durationMs: 1500,
    });
    expect(result).not.toHaveProperty("notice");
    expect(result?.status === "ready" && result.url).toBe("blob:test-1-3");
    expect(h.controller.current()).toBe(result);
    expect(h.videoTrack.stopped).toBe(true);
    expect(h.audioTrack.stopped).toBe(true);
    expect(h.audio.released).toBe(1);

    // 已完成的 stop 幂等，不重新开启。
    await expect(h.controller.stop()).resolves.toBe(result);

    h.controller.discard();
    expect(h.revoked).toEqual(["blob:test-1-3"]);
    expect(h.controller.current()).toBeNull();
    expect(h.controller.isActive()).toBe(false);
  });

  it("达到 5 分钟自动停止并携带部分结果与提示，不挂起", async () => {
    const h = harness();
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    const rec = h.recorders[0]!;
    h.timers.advance(MAX_RECORDING_MS);
    expect(rec.stopCalls).toBe(1);

    rec.emitData(new Blob(["partial"], { type: "video/webm" }));
    rec.emitStop();
    const outcome = h.controller.current();
    expect(outcome).toMatchObject({
      status: "ready",
      durationMs: MAX_RECORDING_MS,
      notice: RECORDING_NOTICES.maxDuration,
    });
    expect(h.timers.pending).toBe(0);
    await expect(h.controller.stop()).resolves.toBe(outcome);
  });

  it("录制错误转为不可用提示并清理轨道", async () => {
    const h = harness();
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    const rec = h.recorders[0]!;
    rec.emitError();
    const outcome = h.controller.current();
    expect(outcome).toEqual({ status: "unavailable", notice: RECORDING_NOTICES.failed });
    expect(h.videoTrack.stopped).toBe(true);
    expect(h.audioTrack.stopped).toBe(true);
    expect(h.audio.released).toBe(1);
    await expect(h.controller.stop()).resolves.toEqual(outcome);
    expect(h.urls).toEqual([]);
  });

  it("没有有效分片时提示空录像且不创建 URL", async () => {
    const h = harness();
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    const rec = h.recorders[0]!;
    const pending = h.controller.stop();
    rec.emitData(new Blob([]));
    rec.emitStop();
    const outcome = await pending;
    expect(outcome).toEqual({ status: "unavailable", notice: RECORDING_NOTICES.empty });
    expect(h.urls).toEqual([]);
    expect(h.revoked).toEqual([]);
  });

  it("discard 丢弃进行中的录制并释放轨道和音频抽头", async () => {
    const h = harness();
    h.controller.start({ enabled: true, canvas: h.canvas, audio: h.audio });
    const rec = h.recorders[0]!;
    h.controller.discard();
    expect(rec.stopCalls).toBe(1);
    expect(h.videoTrack.stopped).toBe(true);
    expect(h.audioTrack.stopped).toBe(true);
    expect(h.audio.released).toBe(1);
    expect(h.controller.current()).toBeNull();
    expect(h.controller.isActive()).toBe(false);
    await expect(h.controller.stop()).resolves.toBeNull();
  });

  it("没有可用音轨时仅录制画面并附带提示", async () => {
    const h = harness();
    const audio: RecordingAudioSource = {
      createRecordingTrack: () => null,
      stopRecordingCapture: () => { h.audio.released++; },
    };
    h.controller.start({ enabled: true, canvas: h.canvas, audio });
    const rec = h.recorders[0]!;
    expect((rec.stream as FakeStream).tracks).toHaveLength(1);
    expect((rec.stream as FakeStream).tracks[0]?.kind).toBe("video");
    expect(h.audio.released).toBe(1);

    const pending = h.controller.stop();
    rec.emitData(new Blob(["v"], { type: "video/webm" }));
    rec.emitStop();
    const outcome = await pending;
    expect(outcome).toMatchObject({
      status: "ready",
      notice: RECORDING_NOTICES.audioUnavailable,
    });
  });

  it("缺少 MediaRecorder 或 captureStream 时给出不支持/捕获失败提示", async () => {
    const h = harness();
    const canvasWithoutCapture = {} as CaptureCanvas;
    h.controller.start({ enabled: true, canvas: canvasWithoutCapture, audio: h.audio });
    expect(h.controller.current()).toEqual({
      status: "unavailable",
      notice: RECORDING_NOTICES.captureFailed,
    });

    const h2 = harness({ MediaRecorder: undefined });
    // 测试环境 node 没有 MediaRecorder，解析后仍不可用。
    h2.controller.start({ enabled: true, canvas: h2.canvas, audio: h2.audio });
    expect(h2.controller.current()).toEqual({
      status: "unavailable",
      notice: RECORDING_NOTICES.unsupported,
    });
    expect(h2.captureCalls).toBe(0);
  });
});
