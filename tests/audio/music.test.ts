import { afterEach, expect, it, vi } from "vitest";
import { TrainingMusic } from "../../src/audio/music";

const starts: { offset: number; loop: boolean; duration?: number; when?: number }[] = [];
let stops = 0;
interface GainEvent { type: string; value: number; time: number }
interface FakeGainNode {
  gain: {
    value: number;
    events: GainEvent[];
    setValueAtTime(value: number, time: number): void;
    linearRampToValueAtTime(value: number, time: number): void;
    exponentialRampToValueAtTime(value: number, time: number): void;
    cancelScheduledValues(time: number): void;
  };
  connected: unknown[];
  disconnected: unknown[];
  connect(target: unknown): void;
  disconnect(target?: unknown): void;
}
interface FakeSource {
  buffer: unknown;
  loop: boolean;
  onended: (() => void) | null;
  connect(target: unknown): void;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}
const gains: FakeGainNode[] = [];
const SAMPLE_RATE = 48000;

function makePcm(seconds: number, sample: (t: number, ch: number) => number, channels = 1): Float32Array[] {
  const length = Math.round(seconds * SAMPLE_RATE);
  return Array.from({ length: channels }, (_, ch) => {
    const data = new Float32Array(length);
    for (let i = 0; i < length; i++) data[i] = sample(i / SAMPLE_RATE, ch);
    return data;
  });
}

class FakeContext {
  currentTime = 0;
  state = "running";
  sampleRate = SAMPLE_RATE;
  baseLatency: number | undefined = 0.01;
  outputLatency: number | undefined = 0.04;
  destination = {};
  recordDestinations: { node: unknown; track: { stopped: boolean; stop(): void } }[] = [];
  createMediaStreamDestination() {
    const track = { stopped: false, stop() { track.stopped = true; } };
    const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
    const node = { stream };
    this.recordDestinations.push({ node, track });
    return node;
  }
  createGain() {
    const events: GainEvent[] = [];
    const param: FakeGainNode["gain"] = {
      value: 1,
      events,
      setValueAtTime(value, time) { events.push({ type: "set", value, time }); },
      linearRampToValueAtTime(value, time) { events.push({ type: "linear", value, time }); },
      exponentialRampToValueAtTime(value, time) { events.push({ type: "exp", value, time }); },
      cancelScheduledValues(time) {
        events.push({ type: "cancel", value: 0, time });
        // 模拟真实实现：取消未完成斜坡会改变当前值。
        param.value = -1;
      },
    };
    const node: FakeGainNode = {
      gain: param,
      connected: [],
      disconnected: [],
      connect: (target) => { node.connected.push(target); },
      disconnect: (target?: unknown) => { node.disconnected.push(target); },
    };
    gains.push(node);
    return node;
  }
  createBufferSource() {
    const node: FakeSource = {
      buffer: null, loop: false, onended: null,
      connect() {},
      start: (when = 0, offset = 0, duration?: number) => {
        const entry: { offset: number; loop: boolean; duration?: number; when?: number } = { offset, loop: node.loop };
        if (duration !== undefined) {
          entry.duration = duration;
          entry.when = when;
        }
        starts.push(entry);
      },
      stop: () => { stops++; },
    };
    return node;
  }
  decodeAudioData() {
    const channels = makePcm(2, (t) => 0.5 * Math.sin(2 * Math.PI * 220 * t));
    const length = channels[0]!.length;
    return Promise.resolve({
      duration: length / SAMPLE_RATE,
      length,
      numberOfChannels: channels.length,
      sampleRate: SAMPLE_RATE,
      getChannelData: (ch: number) => channels[ch] ?? channels[0]!,
    });
  }
  close() {}
}
let ctx: FakeContext;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function loaded() {
  starts.length = 0;
  stops = 0;
  gains.length = 0;
  ctx = new FakeContext();
  vi.stubGlobal("AudioContext", function () { return ctx; });
  vi.stubGlobal("Worker", class {
    onmessage?: (e: { data: { bpm: number; segments: [] } }) => void;
    postMessage(message: { type: string }) {
      if (message.type === "finish") this.onmessage?.({ data: { bpm: 0, segments: [] } });
    }
    terminate() {}
  });
  const music = new TrainingMusic();
  await music.load(new Blob(["x"]), new AbortController().signal);
  return music;
}

it("低帧率下按各自时钟进度判断漂移，不逐帧重启", async () => {
  const music = await loaded();
  music.sync(0, true);
  for (let frame = 1; frame <= 8; frame++) {
    ctx.currentTime += 0.25;
    music.sync(frame * 250, true);
  }
  expect(starts).toHaveLength(1);
  expect(starts[0].offset).toBe(0);
});

it("分析可取消：中止后不采用结果", async () => {
  const music = await loaded();
  const controller = new AbortController();
  vi.stubGlobal("Worker", class {
    onmessage?: (e: unknown) => void;
    postMessage() {}
    terminate() {}
  });
  const task = music.load(new Blob(["x"]), controller.signal);
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(music.beatsMs).toEqual([]);
});

it("通道增益只反映本局实际设值：无源为 0，播放时保持已设值", async () => {
  const music = await loaded();
  expect(music.channelGain).toBe(0);
  music.setVolume(0.8 * 0.6);
  music.sync(0, true);
  expect(music.channelGain).toBeCloseTo(0.48);
  music.setVolume(0);
  expect(music.channelGain).toBe(0);
  music.setVolume(0.5);
  ctx.state = "suspended";
  expect(music.channelGain).toBe(0);
  ctx.state = "running";
  expect(music.channelGain).toBe(0.5);
  music.sync(0, false);
  expect(music.channelGain).toBe(0);
});

it("暂停停源，恢复与跳转按会话时间重对齐并循环", async () => {
  const music = await loaded();
  music.sync(0, true);
  music.sync(400, false);
  expect(stops).toBe(1);
  ctx.currentTime += 1;
  music.sync(5000, true);
  expect(starts.at(-1)).toEqual({ offset: 1, loop: true });
  ctx.currentTime += 0.5;
  music.sync(8200, true);
  expect(starts).toHaveLength(3);
  expect(starts.at(-1)?.offset).toBeCloseTo(0.2, 5);
});

it("录制接线失败时释放输出轨，不把无声轨报为录制成功", async () => {
  const music = await loaded();
  gains[0]!.connect = () => { throw new Error("cannot connect"); };
  expect(music.createRecordingTrack()).toBeNull();
  expect(ctx.recordDestinations[0]?.track.stopped).toBe(true);
});

it("录制抽头捕获音乐增益（含短时增强），停止时断开并停止输出轨", async () => {
  const noContext = new TrainingMusic();
  expect(noContext.createRecordingTrack()).toBeNull();

  const music = await loaded();
  music.setVolume(0.5);
  music.sync(0, true);
  const musicGain = gains[0]!;
  expect(musicGain.connected).toEqual([ctx.destination]);

  const track = music.createRecordingTrack();
  expect(track).not.toBeNull();
  expect(ctx.recordDestinations).toHaveLength(1);
  const dest = ctx.recordDestinations[0]!;
  expect(music.createRecordingTrack()).toBe(track);
  expect(musicGain.connected).toEqual([ctx.destination, dest.node]);

  // 短时增强复用音乐增益节点，录像抽头直接拿到含包络的增益。
  ctx.currentTime = 0.5;
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 2, durationMs: 150 }))
    .toMatchObject({ audio: "boost" });
  expect(gains).toHaveLength(1);
  expect(musicGain.connected).toEqual([ctx.destination, dest.node]);

  // 静音取消增强只改同一增益节点的包络，不改变录像抽头。
  ctx.currentTime = 0.52;
  music.setVolume(0);
  expect(musicGain.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 0.52 },
    { type: "set", value: 0, time: 0.52 },
  ]);
  expect(musicGain.connected).toEqual([ctx.destination, dest.node]);

  music.stopRecordingCapture();
  expect(dest.track.stopped).toBe(true);
  expect(musicGain.disconnected).toContain(dest.node);

  // 停止后可重新建立抽头（新目标节点，重新接入音乐增益）。
  const next = music.createRecordingTrack();
  expect(next).not.toBeNull();
  expect(ctx.recordDestinations).toHaveLength(2);
  const nextDest = ctx.recordDestinations[1]!;
  expect(musicGain.connected.at(-1)).toBe(nextDest.node);
  music.stopRecordingCapture();
  expect(nextDest.track.stopped).toBe(true);
});


it("timelineWindow 按窗口起点取实际拍点并跨曲目循环，timeline 保持从 0 行为", async () => {
  const music = await loaded();
  music.beatsMs = [250, 900, 1500];
  expect(music.timeline(1000)).toEqual([250, 900]);
  expect(music.timeline(3000)).toEqual([250, 900, 1500, 2250, 2900]);
  expect(music.timelineWindow(0, 1000)).toEqual([250, 900]);
  expect(music.timelineWindow(1000, 1000)).toEqual([500]);
  expect(music.timelineWindow(1600, 1000)).toEqual([650]);
  expect(music.timelineWindow(1600, 3000)).toEqual([650, 1300, 1900, 2650]);
});


it("同步诊断：容忍窗口内记录漂移，重启/换局/清理重置计数并暴露上下文", async () => {
  const bare = new TrainingMusic();
  expect(bare.contextDiagnostics).toEqual({
    contextState: "none", sampleRate: 0, baseLatencyMs: 0, outputLatencyMs: 0,
    hasSource: 0, syncDriftMs: 0, syncRestarts: 0,
  });

  const music = await loaded();
  music.sync(0, true);
  expect(music.contextDiagnostics).toEqual({
    contextState: "running", sampleRate: 48000, baseLatencyMs: 10, outputLatencyMs: 40,
    hasSource: 1, syncDriftMs: 0, syncRestarts: 1,
  });
  ctx.currentTime = 1.03;
  music.sync(1000, true); // 偏差 30 ms，仍在 65 ms 内不重启
  expect(starts).toHaveLength(1);
  expect(music.contextDiagnostics.syncDriftMs).toBe(30);
  expect(music.contextDiagnostics.syncRestarts).toBe(1);

  ctx.currentTime = 2.5;
  music.sync(2000, true); // 偏差 500 ms 触发重启
  expect(starts).toHaveLength(2);
  expect(music.contextDiagnostics.syncDriftMs).toBe(0);
  expect(music.contextDiagnostics.syncRestarts).toBe(2);

  ctx.currentTime = 3;
  music.sync(0, true); // 明显回退：新一轮重置计数后本次起点记为 1
  expect(music.contextDiagnostics.syncDriftMs).toBe(0);
  expect(music.contextDiagnostics.syncRestarts).toBe(1);

  ctx.baseLatency = undefined;
  ctx.outputLatency = undefined;
  expect(music.contextDiagnostics).toMatchObject({ baseLatencyMs: 0, outputLatencyMs: 0 });

  music.clear();
  expect(music.contextDiagnostics).toMatchObject({
    contextState: "running", hasSource: 0, syncDriftMs: 0, syncRestarts: 0,
  });

  await music.load(new Blob(["next"]), new AbortController().signal);
  music.sync(0, true);
  expect(music.contextDiagnostics).toMatchObject({
    hasSource: 1, syncDriftMs: 0, syncRestarts: 1,
  });
});

it("命中短时增强：在音乐增益节点上做起音/保持/回落包络并返回完整 meta", async () => {
  const music = await loaded();
  music.setVolume(0.48);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  const meta = music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  expect(meta).toEqual({
    audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
  });
  expect(music.channelGain).toBe(0.48);
  expect(gains[0]!.gain.events).toEqual([
    { type: "cancel", value: 0, time: 0.5 },
    { type: "set", value: 0.48, time: 0.5 },
    { type: "linear", value: 0.72, time: 0.505 },
    { type: "set", value: 0.72, time: 0.53 },
    { type: "exp", value: 0.48, time: 0.65 },
  ]);
});

it("命中短时增强：超过削波上限时截到 0.98 并标记 clipped，不压低已有增益", async () => {
  const music = await loaded();
  music.setVolume(0.8);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  const meta = music.playHitBoost({ boostDb: 12, boostFactor: Math.pow(10, 12 / 20), durationMs: 150 });
  expect(meta).toEqual({
    audio: "boost", gain: 0.98, boost: 1.22, boostDb: 12, durationMs: 150, boostClipped: 1,
  });
  expect(gains[0]!.gain.events.slice(-3)).toEqual([
    { type: "linear", value: 0.98, time: 0.505 },
    { type: "set", value: 0.98, time: 0.53 },
    { type: "exp", value: 0.8, time: 0.65 },
  ]);

  const high = await loaded();
  high.setVolume(0.99);
  high.sync(0, true);
  ctx.currentTime = 0.5;
  expect(high.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 })).toEqual({
    audio: "boost", gain: 0.99, boost: 1, boostDb: 6, durationMs: 150, boostClipped: 1,
  });
});

it("命中短时增强：连点重触发取消旧包络，保持阶段从当前值连续延伸到目标", async () => {
  const music = await loaded();
  music.setVolume(0.48);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 })).toMatchObject({ audio: "boost" });
  ctx.currentTime = 0.51; // 仍处于保持段，当前值应为目标 0.72 而不是基准 0.48
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 })).toMatchObject({ audio: "boost" });
  const events = gains[0]!.gain.events;
  expect(events.slice(-5)).toEqual([
    { type: "cancel", value: 0, time: 0.51 },
    { type: "set", value: 0.72, time: 0.51 },
    { type: "linear", value: 0.72, time: 0.515 },
    { type: "set", value: 0.72, time: 0.54 },
    { type: "exp", value: 0.48, time: 0.66 },
  ]);
  for (const event of events.slice(-4, -1)) expect(event.value).toBeGreaterThanOrEqual(0.72 - 1e-12);
  expect(events.at(-1)).toEqual({ type: "exp", value: 0.48, time: 0.66 });
});

it("起音期间连续三次命中，第三次从上一次实际起点插值", async () => {
  const music = await loaded();
  music.setVolume(0.4);
  music.sync(0, true);
  for (const time of [0.5, 0.5025, 0.505]) {
    ctx.currentTime = time;
    music.playHitBoost({ boostDb: 6, boostFactor: 2, durationMs: 150 });
  }
  const held = gains[0]!.gain.events.filter(e => e.type === "set" && e.time === 0.505);
  expect(held[0]?.value).toBeCloseTo(0.7);
});

it("命中短时增强：衰减阶段重触发从指数包络的当前中间值连续衔接，不跌回基准", async () => {
  const music = await loaded();
  music.setVolume(0.48);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 })).toMatchObject({ audio: "boost" });
  ctx.currentTime = 0.59; // 0.53–0.65 指数衰减中段（未到 0.65 结束）
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 })).toMatchObject({ audio: "boost" });
  const held = 0.72 * Math.pow(0.48 / 0.72, (0.59 - 0.53) / (0.65 - 0.53));
  expect(held).toBeGreaterThan(0.48);
  expect(held).toBeLessThan(0.72);
  const events = gains[0]!.gain.events;
  const tail = events.slice(-5);
  expect(tail[0]).toEqual({ type: "cancel", value: 0, time: 0.59 });
  expect(tail[1]).toMatchObject({ type: "set", time: 0.59 });
  expect(tail[1]!.value).toBeCloseTo(held, 6);
  expect(tail[2]).toEqual({ type: "linear", value: 0.72, time: 0.595 });
  expect(tail[3]).toEqual({ type: "set", value: 0.72, time: 0.62 });
  expect(tail[4]).toEqual({ type: "exp", value: 0.48, time: 0.74 });
  for (const event of tail.slice(1, 4)) expect(event.value).toBeGreaterThanOrEqual(held - 1e-6);
  expect(tail[1]!.value).toBeGreaterThan(0.48);
  expect(events.filter((event) => event.time === 0.59 && event.type === "set"))
    .toEqual([{ type: "set", value: tail[1]!.value, time: 0.59 }]);
});

it("命中短时增强：暂停、改音量、静音、重对齐、重启、停止与清理都会取消包络回到基准音量", async () => {
  const music = await loaded();
  music.setVolume(0.48);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 0.52;
  music.sync(500, false); // 暂停
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 0.52 },
    { type: "set", value: 0.48, time: 0.52 },
  ]);

  ctx.currentTime = 1;
  music.sync(700, true);
  ctx.currentTime = 1.1;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 1.12;
  music.setVolume(0.6); // 改音量
  expect(music.channelGain).toBe(0.6);
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 1.12 },
    { type: "set", value: 0.6, time: 1.12 },
  ]);

  ctx.currentTime = 1.2;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 1.22;
  music.sync(3000, true); // 偏离过大（仍在增强包络内）触发重对齐
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 1.22 },
    { type: "set", value: 0.6, time: 1.22 },
  ]);

  ctx.currentTime = 2;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 2.02;
  music.stopHitBoost();
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.02 },
    { type: "set", value: 0.6, time: 2.02 },
  ]);

  ctx.currentTime = 2.1;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 2.12;
  music.setVolume(0); // 静音
  expect(music.channelGain).toBe(0);
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.12 },
    { type: "set", value: 0, time: 2.12 },
  ]);
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "muted" });
  ctx.currentTime = 2.15;
  music.setVolume(0.6);

  ctx.currentTime = 2.2;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 2.22;
  music.sync(0, true); // 换局/回跳重启音源
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.22 },
    { type: "set", value: 0.6, time: 2.22 },
  ]);

  ctx.currentTime = 2.3;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 2.32;
  music.clear();
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.32 },
    { type: "set", value: 0.6, time: 2.32 },
  ]);
});

it("命中短时增强：无缓冲/无源/挂起/静音/非法参数返回 silent", async () => {
  const bare = new TrainingMusic();
  expect(bare.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "no-buffer" });
  const music = await loaded();
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "no-source" });
  music.setVolume(0.5);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "gain" });
  expect(music.playHitBoost({ boostDb: Number.NaN, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "gain" });
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 0 }))
    .toEqual({ audio: "silent", gain: 0, reason: "gain" });
  ctx.state = "suspended";
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "suspended" });
  ctx.state = "running";
  music.setVolume(0);
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "muted" });
  music.clear();
  expect(music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 }))
    .toEqual({ audio: "silent", gain: 0, reason: "no-buffer" });
});


/** 预检桩：Audio 在 src 赋值后异步给出时长或错误。 */
function fakeAudio(mode: "metadata" | "error", seconds = 1200) {
  return class {
    preload = "";
    duration = 0;
    onloadedmetadata: (() => void) | null = null;
    onerror: (() => void) | null = null;
    loads = 0;
    removeAttribute() {}
    load() { this.loads++; }
    set src(_value: string) {
      setTimeout(() => {
        if (mode === "error") this.onerror?.();
        else { this.duration = seconds; this.onloadedmetadata?.(); }
      }, 0);
    }
  };
}

function stubObjectUrls(created: string[] = [], revoked: string[] = []) {
  let seq = 0;
  // 只替换两个静态方法，保留 URL 构造器给 Worker 路径使用。
  const Original = URL;
  class StubURL extends Original {
    static createObjectURL() { const url = `blob:probe-${++seq}`; created.push(url); return url; }
    static revokeObjectURL(url: string) { revoked.push(url); }
  }
  vi.stubGlobal("URL", StubURL);
  return { created, revoked };
}

it("媒体元数据预检超时长：解码前拒绝并释放 URL", async () => {
  const { revoked } = stubObjectUrls();
  vi.stubGlobal("Audio", fakeAudio("metadata", 1200));
  const music = new TrainingMusic();
  await expect(music.load(new Blob(["x"]), new AbortController().signal))
    .rejects.toThrow("请选择时长 0.2 秒至 15 分钟的音乐");
  expect(revoked).toEqual(["blob:probe-1"]);
  expect(music.durationMs).toBe(0);
});

it("预检失败时回退解码，正常格式不受影响", async () => {
  const { revoked } = stubObjectUrls();
  vi.stubGlobal("Audio", fakeAudio("error"));
  ctx = new FakeContext();
  vi.stubGlobal("AudioContext", function () { return ctx; });
  vi.stubGlobal("Worker", class {
    onmessage?: (e: { data: { bpm: number; segments: [] } }) => void;
    postMessage(message: { type: string }) {
      if (message.type === "finish") this.onmessage?.({ data: { bpm: 0, segments: [] } });
    }
    terminate() {}
  });
  const music = new TrainingMusic();
  await music.load(new Blob(["x"]), new AbortController().signal);
  expect(music.durationMs).toBe(2000);
  expect(revoked).toEqual(["blob:probe-1"]);
});

it("分析中途中止：停止分块并拒绝，不遗留未处理拒绝", async () => {
  const posted: string[] = [];
  let firstChunk: () => void = () => {};
  const chunkPosted = new Promise<void>((resolve) => { firstChunk = resolve; });
  vi.stubGlobal("Worker", class {
    onmessage?: (e: unknown) => void;
    onerror?: (e: unknown) => void;
    postMessage(message: { type: string }) {
      posted.push(message.type);
      if (message.type === "chunk") firstChunk();
    }
    terminate() {}
  });
  vi.stubGlobal("AudioContext", function () {
    return {
      state: "running", currentTime: 0, destination: {},
      createGain: () => ({ gain: { value: 1 }, connect() {} }),
      createBufferSource: () => ({ buffer: null, loop: false, connect() {}, start() {}, stop() {} }),
      decodeAudioData: () => {
        const data = new Float32Array(48000 * 60);
        return Promise.resolve({ duration: 60, length: data.length, numberOfChannels: 1, sampleRate: 48000,
          getChannelData: () => data });
      },
      close() {},
    };
  });
  const controller = new AbortController();
  const music = new TrainingMusic();
  const task = music.load(new Blob(["x"]), controller.signal);
  // 至少已送出第一块、正处在让出点，再中止。
  await chunkPosted;
  controller.abort();
  const settled = await Promise.race([
    task.then(() => "resolved", (error: unknown) => error),
    new Promise((resolve) => setTimeout(() => resolve("timeout"), 1000)),
  ]);
  expect(settled).toMatchObject({ name: "AbortError" });
  // 60 s 每块 2 s 共 30 块；中止后不再继续复制。
  expect(posted.length).toBeLessThan(30);
});

/** 与其它用例相同的 60 s 单声道解码桩。 */
function stubLongDecode() {
  vi.stubGlobal("AudioContext", function () {
    return {
      state: "running", currentTime: 0, destination: {},
      createGain: () => ({ gain: { value: 1 }, connect() {} }),
      createBufferSource: () => ({ buffer: null, loop: false, connect() {}, start() {}, stop() {} }),
      decodeAudioData: () => {
        const data = new Float32Array(48000 * 60);
        return Promise.resolve({ duration: 60, length: data.length, numberOfChannels: 1, sampleRate: 48000,
          getChannelData: () => data });
      },
      close() {},
    };
  });
}

it("Worker 复制途中失败：立即停止分块并拒绝", async () => {
  const posted: string[] = [];
  let failures = 0;
  vi.stubGlobal("Worker", class {
    onmessage?: (e: unknown) => void;
    onerror?: (e: unknown) => void;
    postMessage(message: { type: string }) {
      posted.push(message.type);
      if (message.type === "chunk" && ++failures === 2) this.onerror?.(new Error("boom"));
    }
    terminate() {}
  });
  stubLongDecode();
  const music = new TrainingMusic();
  await expect(music.load(new Blob(["x"]), new AbortController().signal)).rejects.toThrow("音乐分析失败");
  expect(posted.length).toBeLessThan(30);
});

it("预检期间中止：拒绝、释放 URL 并中止媒体加载", async () => {
  const { revoked } = stubObjectUrls();
  const started = Promise.withResolvers<void>();
  let loads = 0;
  vi.stubGlobal("Audio", class {
    preload = ""; duration = 0; onloadedmetadata: (() => void) | null = null;
    onerror: (() => void) | null = null;
    removeAttribute() {}
    load() { loads++; }
    set src(_value: string) { started.resolve(); }
  });
  const controller = new AbortController();
  const music = new TrainingMusic();
  const task = music.load(new Blob(["x"]), controller.signal);
  await started.promise;
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: "AbortError" });
  expect(revoked).toEqual(["blob:probe-1"]);
  expect(loads).toBe(1);
});

it("预检超时：回退解码并中止媒体加载", async () => {
  vi.useFakeTimers();
  try {
    const { revoked } = stubObjectUrls();
    let loads = 0;
    vi.stubGlobal("Audio", class {
      preload = ""; duration = 0; onloadedmetadata: (() => void) | null = null;
      onerror: (() => void) | null = null;
      removeAttribute() {}
      load() { loads++; }
      set src(_value: string) {}
    });
    ctx = new FakeContext();
    vi.stubGlobal("AudioContext", function () { return ctx; });
    vi.stubGlobal("Worker", class {
      onmessage?: (e: { data: { bpm: number; segments: [] } }) => void;
      postMessage(message: { type: string }) {
        if (message.type === "finish") this.onmessage?.({ data: { bpm: 0, segments: [] } });
      }
      terminate() {}
    });
    const music = new TrainingMusic();
    const task = music.load(new Blob(["x"]), new AbortController().signal);
    // 先让 arrayBuffer/解码桩的微任务跑完并挂上探测定时器，再推进 5 s 超时。
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(6000);
    await expect(task).resolves.toBeUndefined();
    expect(music.durationMs).toBe(2000);
    expect(revoked).toEqual(["blob:probe-1"]);
    expect(loads).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

it("预检边界：容器略超 900 s 仍交给解码精检", async () => {
  const { revoked } = stubObjectUrls();
  vi.stubGlobal("Audio", fakeAudio("metadata", 900.5));
  ctx = new FakeContext();
  vi.stubGlobal("AudioContext", function () { return ctx; });
  vi.stubGlobal("Worker", class {
    onmessage?: (e: { data: { bpm: number; segments: [] } }) => void;
    postMessage(message: { type: string }) {
      if (message.type === "finish") this.onmessage?.({ data: { bpm: 0, segments: [] } });
    }
    terminate() {}
  });
  const music = new TrainingMusic();
  await music.load(new Blob(["x"]), new AbortController().signal);
  expect(music.durationMs).toBe(2000);
  expect(revoked).toEqual(["blob:probe-1"]);
});
