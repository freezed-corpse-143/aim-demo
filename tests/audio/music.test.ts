import { afterEach, expect, it, vi } from "vitest";
import { TrainingMusic } from "../../src/audio/music";
import type { LogEvent } from "../../src/model/types";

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
  stoppedAt?: number;
  connect(target: unknown): void;
  start(when?: number, offset?: number, duration?: number): void;
  stop(when?: number): void;
}
const gains: FakeGainNode[] = [];
const sources: FakeSource[] = [];
const SAMPLE_RATE = 48000;
let customChannels: Float32Array[] | null = null;

function makePcm(seconds: number, sample: (t: number, ch: number) => number, channels = 1): Float32Array[] {
  const length = Math.round(seconds * SAMPLE_RATE);
  return Array.from({ length: channels }, (_, ch) => {
    const data = new Float32Array(length);
    for (let i = 0; i < length; i++) data[i] = sample(i / SAMPLE_RATE, ch);
    return data;
  });
}

function pulsePcm(
  seconds: number,
  pulses: readonly { atMs: number; amp: number; ms?: number; hz?: number }[],
  channels = 1,
): Float32Array[] {
  return makePcm(seconds, (t) => {
    let value = 0;
    const ms = t * 1000;
    for (const pulse of pulses) {
      const dt = ms - pulse.atMs;
      if (dt >= 0 && dt < (pulse.ms ?? 40)) {
        value += pulse.amp * Math.sin(2 * Math.PI * (pulse.hz ?? 440) * (dt / 1000));
      }
    }
    return value;
  }, channels);
}

function expectSilent(meta: LogEvent["meta"], reason?: string): void {
  expect(meta).toMatchObject({ audio: "silent", gain: 0 });
  expect(meta?.reason).toEqual(expect.any(String));
  if (reason !== undefined) expect(meta?.reason).toBe(reason);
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
        sources.push(node);
      },
      stop: (when?: number) => { stops++; node.stoppedAt = when; },
    };
    return node;
  }
  decodeAudioData() {
    const channels = customChannels ?? makePcm(2, (t) => 0.5 * Math.sin(2 * Math.PI * 220 * t));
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
  customChannels = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function loaded() {
  starts.length = 0;
  stops = 0;
  gains.length = 0;
  sources.length = 0;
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

it("命中回声：选择完整播放的实际拍点并带预卷，不再重放静音的四分之一拍前片段", async () => {
  customChannels = pulsePcm(2, [{ atMs: 500, amp: 0.8, ms: 30 }]);
  const music = await loaded();
  music.beatsMs = [500];
  music.setVolume(0.5);
  music.sync(0, true);
  ctx.currentTime = 0.6; // 拍点后 100 ms：不足 120 ms，按近期历史回退而非当前拍
  const early = music.playHitEcho(0.2);
  expect(early).toMatchObject({ audio: "echo", offsetMs: 500, durationMs: 100, gain: 0.2 });
  expect(early?.beatMs).toBeUndefined();
  ctx.currentTime = 0.62; // 拍点后 120 ms：完整拍点可用，带 4 ms 预卷
  const meta = music.playHitEcho(0.2);
  expect(meta).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 496, beatMs: 500, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 1,
    peak: expect.any(Number), rms: expect.any(Number), boost: 1,
    playheadMs: 620, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 120,
    outputPeakEstimate: expect.any(Number),
    analysisBpm: 0, beatCount: 1, beatCached: 0, syncDriftMs: 0, syncRestarts: 1,
  });
  expect(Number(meta?.peak)).toBeGreaterThan(0.7);
  expect(Number(meta?.rms)).toBeGreaterThan(0);
  expect(Number(meta?.outputPeakEstimate)).toBeCloseTo(Number(meta?.peak) * 0.2, 9);
  expect(starts.at(-1)).toMatchObject({ offset: 0.496, loop: true, duration: 0.12, when: 0.62 });
});

it("命中回声：按实际拍点时间戳处理变速/跳拍且不取未来拍点", async () => {
  customChannels = makePcm(2, () => 0.5);
  const music = await loaded();
  music.beatsMs = [300, 1100, 1500];
  music.sync(0, true);
  ctx.currentTime = 1.25; // 最近已完整播放拍点 1100；1500 尚未到达
  expect(music.playHitEcho(0.2)).toMatchObject({
    audio: "echo", beatMs: 1100, offsetMs: 1096, durationMs: 120, gain: 0.2,
  });
  ctx.currentTime = 1.62; // 1500 拍点已完整播放 120 ms
  expect(music.playHitEcho(0.2)).toMatchObject({
    audio: "echo", beatMs: 1500, offsetMs: 1496, durationMs: 120,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 1.496, loop: true, duration: 0.12, when: 1.62 });
});

it("命中回声：评估全部最近候选选 RMS 最强强拍，平手取最新，全弱取最近弱拍", async () => {
  customChannels = pulsePcm(2, [
    { atMs: 200, amp: 0.9, ms: 40 },
    { atMs: 500, amp: 0.3, ms: 40 },
    { atMs: 800, amp: 0.7, ms: 40 },
    { atMs: 1100, amp: 0.3, ms: 40 },
    { atMs: 1400, amp: 0.3, ms: 40 },
  ]);
  const music = await loaded();
  music.beatsMs = [200, 500, 800, 1100, 1400];
  music.sync(0, true);
  ctx.currentTime = 1.8; // 最近 4 个可用候选为 1400/1100/800/500，200 超出上限不参与
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo", beatMs: 800, offsetMs: 796, durationMs: 120 });

  customChannels = pulsePcm(2, [
    { atMs: 500, amp: 0.5, ms: 40 },
    { atMs: 900, amp: 0.5, ms: 40 },
  ]);
  const tied = await loaded();
  tied.beatsMs = [500, 900];
  tied.sync(0, true);
  ctx.currentTime = 1.1;
  expect(tied.playHitEcho(0.2)).toMatchObject({ audio: "echo", beatMs: 900, offsetMs: 896 });

  customChannels = pulsePcm(2, [
    { atMs: 500, amp: 0.05, ms: 40 },
    { atMs: 900, amp: 0.02, ms: 40 },
  ]);
  const weak = await loaded();
  weak.beatsMs = [500, 900];
  weak.sync(0, true);
  ctx.currentTime = 1.1;
  expect(weak.playHitEcho(0.2)).toMatchObject({ audio: "echo", beatMs: 900, offsetMs: 896 });
});

it("命中回声：跳过静音候选，弱片段最多 4 倍且输出峰值不超过传入增益", async () => {
  customChannels = pulsePcm(2, [
    { atMs: 500, amp: 0.8, ms: 40 },
    { atMs: 1000, amp: 0.02, ms: 40 },
  ]);
  const music = await loaded();
  music.beatsMs = [500, 1000, 1500];
  music.sync(0, true);
  ctx.currentTime = 1.2; // 1500 未到；1000 弱拍，回看较近前置强拍 500
  expect(music.playHitEcho(0.2)).toMatchObject({
    audio: "echo", beatMs: 500, offsetMs: 496, gain: 0.2, durationMs: 120,
  });

  customChannels = pulsePcm(2, [{ atMs: 500, amp: 0.05, ms: 40 }]);
  const weakMusic = await loaded();
  weakMusic.beatsMs = [500];
  weakMusic.sync(0, true);
  ctx.currentTime = 0.7;
  const weak = weakMusic.playHitEcho(0.2);
  expect(weak).toMatchObject({
    audio: "echo", beatMs: 500, offsetMs: 496, durationMs: 120,
    chosenType: "weak", candidateCount: 1, boost: 4,
    playheadMs: 700, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 200,
    analysisBpm: 0, beatCount: 1, beatCached: 0, syncDriftMs: 0, syncRestarts: 1,
  });
  expect(Number(weak?.gain)).toBeCloseTo(0.8, 6);
  expect(0.05 * Number(weak?.gain)).toBeLessThanOrEqual(0.2 + 1e-12);
  expect(Number(weak?.gain)).toBeLessThanOrEqual(0.8 + 1e-12);

  customChannels = pulsePcm(2, [{ atMs: 500, amp: 0.001, ms: 40 }]);
  const quietMusic = await loaded();
  quietMusic.beatsMs = [500];
  quietMusic.sync(0, true);
  ctx.currentTime = 0.7; // 近静音候选被跳过；近期回退也为静音
  expectSilent(quietMusic.playHitEcho(0.2), "silent");
  expect(starts).toHaveLength(1);
});

it("命中回声：多声道片段按所有声道测能量，不把仅右声道有声当静音", async () => {
  customChannels = makePcm(2, (t, ch) =>
    ch === 1 && t >= 0.5 && t < 0.54 ? 0.6 * Math.sin(2 * Math.PI * 440 * (t - 0.5)) : 0, 2);
  const music = await loaded();
  music.beatsMs = [500];
  music.sync(0, true);
  ctx.currentTime = 0.7;
  expect(music.playHitEcho(0.2)).toMatchObject({
    audio: "echo", beatMs: 500, offsetMs: 496, gain: 0.2, durationMs: 120,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 0.496, loop: true, duration: 0.12, when: 0.7 });
});

it("录制抽头捕获音乐增益（含增强）与已有/后续回声，停止时全部断开", async () => {
  customChannels = makePcm(2, () => 0.5);
  const music = await loaded();
  music.beatsMs = [500];
  music.setVolume(0.5);
  music.sync(0, true);
  const musicGain = gains[0]!;

  // 抽头开始前已存在的回声声部在创建抽头时也要接入。
  ctx.currentTime = 0.7;
  music.playHitEcho(0.2);
  const existingEcho = gains.at(-1)!;
  const track = music.createRecordingTrack();
  expect(track).not.toBeNull();
  expect(ctx.recordDestinations).toHaveLength(1);
  const dest = ctx.recordDestinations[0]!;
  expect(music.createRecordingTrack()).toBe(track);
  expect(musicGain.connected).toEqual([ctx.destination, dest.node]);
  expect(existingEcho.connected).toEqual([ctx.destination, dest.node]);

  // 短时增强复用音乐增益节点，不需要额外抽头。
  music.playHitBoost({ boostDb: 6, boostFactor: 2, durationMs: 150 });
  expect(musicGain.connected).toContain(dest.node);

  // 抽头开始后新出现的回声直接连接抽头，替换旧回声时解除旧连接。
  ctx.currentTime = 0.9;
  music.playHitEcho(0.2);
  const futureEcho = gains.at(-1)!;
  expect(futureEcho.connected).toEqual([ctx.destination, dest.node]);
  expect(existingEcho.disconnected).toContain(dest.node);

  music.stopRecordingCapture();
  expect(dest.track.stopped).toBe(true);
  expect(musicGain.disconnected).toContain(dest.node);
  expect(futureEcho.disconnected).toContain(dest.node);

  // 停止录制后的回声不再连接录制输出。
  ctx.currentTime = 1.1;
  music.playHitEcho(0.2);
  const afterEcho = gains.at(-1)!;
  expect(afterEcho.connected).toEqual([ctx.destination]);
});

it("命中回声：无拍或长空档使用有界 100 ms 近期历史回退", async () => {
  customChannels = makePcm(8, () => 0.5);
  const music = await loaded();
  music.sync(0, true);
  ctx.currentTime = 0.5;
  const none = music.playHitEcho(0.2);
  expect(none).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 400, durationMs: 100,
    echoBase: 0.2, chosenType: "fallback", candidateCount: 0, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 500, playedStartMs: 0, chosenOccurrenceMs: 400, chosenAgeMs: 100,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 0, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 0.4, loop: true, duration: 0.1, when: 0.5 });
  music.beatsMs = [300];
  ctx.currentTime = 3.5; // 拍点已过去 3.2 s，超出近期音乐上下文
  const gap = music.playHitEcho(0.2);
  expect(gap).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 3400, durationMs: 100,
    echoBase: 0.2, chosenType: "fallback", candidateCount: 0, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 3500, playedStartMs: 0, chosenOccurrenceMs: 3400, chosenAgeMs: 100,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(gap?.beatMs).toBeUndefined();
});

it("命中回声：120 ms 包络为 1 ms 起音、8 ms 满幅、30 ms 快降与 8 ms 收尾，极低增益仍有界", async () => {
  customChannels = makePcm(2, () => 0.5);
  const music = await loaded();
  music.beatsMs = [500];
  music.setVolume(0.5);
  music.sync(0, true);
  ctx.currentTime = 0.7;
  const meta = music.playHitEcho(0.2);
  expect(meta).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 496, beatMs: 500, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 1, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 700, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 200,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  const echoGain = gains.at(-1)!;
  expect(echoGain.connected).toEqual([ctx.destination]);
  const events = echoGain.gain.events;
  expect(events[0]).toEqual({ type: "set", value: 0, time: 0.7 });
  expect(events[1]).toEqual({ type: "linear", value: 0.2, time: 0.701 });
  expect(events[2]).toEqual({ type: "set", value: 0.2, time: 0.708 });
  expect(events[3]?.type).toBe("exp");
  expect(events[3]?.time).toBe(0.73);
  expect(events[3]?.value).toBeCloseTo(0.2 * 0.30, 12);
  expect(events[4]?.type).toBe("exp");
  expect(events[4]?.time).toBe(0.812);
  expect(events[4]?.value).toBeCloseTo(Math.fround(0.2 * 0.01), 9);
  expect(events[5]).toEqual({ type: "linear", value: 0, time: 0.82 });

  const quiet = 3.55e-7;
  ctx.currentTime = 0.9;
  const low = music.playHitEcho(quiet);
  expect(low).toEqual({
    audio: "echo", gain: quiet, offsetMs: 496, beatMs: 500, durationMs: 120,
    echoBase: quiet, chosenType: "strong", candidateCount: 1, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 900, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 400,
    outputPeakEstimate: 1.775e-7, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  const lowEvents = gains.at(-1)!.gain.events;
  expect(lowEvents[0]).toEqual({ type: "set", value: 0, time: 0.9 });
  expect(lowEvents[1]).toEqual({ type: "linear", value: quiet, time: 0.901 });
  expect(lowEvents[2]).toEqual({ type: "set", value: quiet, time: 0.908 });
  expect(lowEvents[3]?.type).toBe("exp");
  expect(lowEvents[3]?.time).toBe(0.93);
  expect(lowEvents[3]?.value).toBeCloseTo(quiet * 0.30, 12);
  expect(lowEvents[4]?.type).toBe("exp");
  expect(lowEvents[4]?.time).toBe(1.012);
  expect(lowEvents[4]?.value).toBeCloseTo(Math.fround(quiet * 0.01), 12);
  expect(Number(lowEvents[4]?.value)).toBeGreaterThan(0);
  expect(lowEvents[5]).toEqual({ type: "linear", value: 0, time: 1.02 });
  let previous = quiet;
  for (const event of lowEvents.slice(1)) {
    expect(event.value).toBeLessThanOrEqual(previous + 1e-15);
    previous = event.value;
  }
  expect(previous).toBe(0);
  const before = sources.length;
  expectSilent(music.playHitEcho(Number.MIN_VALUE), "gain");
  expect(sources).toHaveLength(before);
});

it("命中回声：首次启动只用已播放历史，不借尾部/未来", async () => {
  customChannels = makePcm(2, (t) => (t > 1.9 ? 0.9 : 0.4));
  const music = await loaded();
  music.beatsMs = [0];
  music.sync(0, true);
  ctx.currentTime = 0.03;
  const short = music.playHitEcho(0.2);
  expect(short).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 0, durationMs: 30,
    echoBase: 0.2, chosenType: "fallback", candidateCount: 0, peak: 0.4, rms: 0.4, boost: 1,
    playheadMs: 30, playedStartMs: 0, chosenOccurrenceMs: 0, chosenAgeMs: 30,
    outputPeakEstimate: 0.08, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 0, loop: true, duration: 0.03, when: 0.03 });
  const shortEvents = gains.at(-1)!.gain.events;
  expect(shortEvents[0]).toEqual({ type: "set", value: 0, time: 0.03 });
  expect(shortEvents[1]).toEqual({ type: "linear", value: 0.2, time: 0.0306 });
  expect(shortEvents[2]).toEqual({ type: "set", value: 0.2, time: 0.0348 });
  expect(shortEvents[3]?.type).toBe("exp");
  expect(shortEvents[3]?.time).toBe(0.048);
  expect(shortEvents[3]?.value).toBeCloseTo(0.2 * 0.30, 12);
  expect(shortEvents[4]?.type).toBe("exp");
  expect(shortEvents[4]?.time).toBe(0.0525);
  expect(shortEvents[4]?.value).toBeCloseTo(Math.fround(0.2 * 0.01), 9);
  expect(shortEvents[5]).toEqual({ type: "linear", value: 0, time: 0.06 });
  ctx.currentTime = 0.05;
  const early = music.playHitEcho(0.2);
  expect(early).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 0, durationMs: 50,
    echoBase: 0.2, chosenType: "fallback", candidateCount: 0, peak: 0.4, rms: 0.4, boost: 1,
    playheadMs: 50, playedStartMs: 0, chosenOccurrenceMs: 0, chosenAgeMs: 50,
    outputPeakEstimate: 0.08, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(early?.beatMs).toBeUndefined();
  const earlyEvents = gains.at(-1)!.gain.events;
  expect(earlyEvents[0]).toEqual({ type: "set", value: 0, time: 0.05 });
  expect(earlyEvents[1]).toEqual({ type: "linear", value: 0.2, time: 0.051 });
  expect(earlyEvents[2]).toEqual({ type: "set", value: 0.2, time: 0.058 });
  expect(earlyEvents[3]?.type).toBe("exp");
  expect(earlyEvents[3]?.time).toBe(0.08);
  expect(earlyEvents[4]?.type).toBe("exp");
  expect(earlyEvents[4]?.time).toBe(0.092);
  expect(earlyEvents[5]).toEqual({ type: "linear", value: 0, time: 0.1 });
  ctx.currentTime = 0.12;
  const beat = music.playHitEcho(0.2);
  expect(beat).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 0, beatMs: 0, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 1, peak: 0.4, rms: 0.4, boost: 1,
    playheadMs: 120, playedStartMs: 0, chosenOccurrenceMs: 0, chosenAgeMs: 120,
    outputPeakEstimate: 0.08, analysisBpm: 0, beatCount: 1, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 0, loop: true, duration: 0.12, when: 0.12 });

  const fresh = await loaded();
  fresh.sync(0, true);
  expectSilent(fresh.playHitEcho(0.2), "no-history");
  expect(starts).toHaveLength(1);
});

it("命中回声：循环接缝按实际拍点回看已播放历史", async () => {
  customChannels = makePcm(2, () => 0.5);
  const music = await loaded();
  music.beatsMs = [0, 1900];
  music.sync(0, true);
  ctx.currentTime = 2.05;
  const tail = music.playHitEcho(0.2);
  expect(tail).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 1896, beatMs: 1900, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 2, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 2050, playedStartMs: 0, chosenOccurrenceMs: 1900, chosenAgeMs: 150,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 2, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 1.896, loop: true, duration: 0.12, when: 2.05 });
  ctx.currentTime = 2.15;
  const head = music.playHitEcho(0.2);
  expect(head).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 1996, beatMs: 0, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 3, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 2150, playedStartMs: 0, chosenOccurrenceMs: 2000, chosenAgeMs: 150,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 2, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
  expect(starts.at(-1)).toMatchObject({ offset: 1.996, loop: true, duration: 0.12, when: 2.15 });
});

it("命中回声：暂停恢复沿用同局暂停前历史，换曲/清理不沿用旧曲", async () => {
  customChannels = pulsePcm(2, [
    { atMs: 500, amp: 0.8, ms: 40 },
    { atMs: 900, amp: 0.8, ms: 40 },
  ]);
  const music = await loaded();
  music.beatsMs = [500, 900];
  music.sync(0, true);
  ctx.currentTime = 0.7;
  music.sync(0, false); // 暂停：保留本局已播放历史
  ctx.currentTime = 1;
  music.sync(700, true); // 恢复：elapsed 700 ms
  ctx.currentTime = 1.15; // 本局位置 850 ms；900 ms 拍点尚未播放
  const prePause = music.playHitEcho(0.2);
  expect(prePause).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 496, beatMs: 500, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 1,
    peak: expect.any(Number), rms: expect.any(Number), boost: 1,
    playheadMs: 850, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 350,
    outputPeakEstimate: expect.any(Number),
    analysisBpm: 0, beatCount: 2, beatCached: 0, syncDriftMs: 0, syncRestarts: 2,
  });
  expect(Number(prePause?.outputPeakEstimate)).toBeCloseTo(Number(prePause?.peak) * 0.2, 9);

  customChannels = pulsePcm(2, [{ atMs: 1200, amp: 0.8, ms: 40 }]);
  await music.load(new Blob(["next"]), new AbortController().signal);
  music.beatsMs = [1200];
  music.sync(0, true);
  ctx.currentTime += 1.32;
  const next = music.playHitEcho(0.2);
  expect(next).toEqual({
    audio: "echo", gain: 0.2, offsetMs: 1196, beatMs: 1200, durationMs: 120,
    echoBase: 0.2, chosenType: "strong", candidateCount: 1,
    peak: expect.any(Number), rms: expect.any(Number), boost: 1,
    playheadMs: 1320, playedStartMs: 0, chosenOccurrenceMs: 1200, chosenAgeMs: 120,
    outputPeakEstimate: expect.any(Number),
    analysisBpm: 0, beatCount: 1, beatCached: 0, syncDriftMs: 0, syncRestarts: 1,
  });
  expect(Number(next?.outputPeakEstimate)).toBeCloseTo(Number(next?.peak) * 0.2, 9);
});

it("命中回声：静音、无源、挂起、零增益、无历史与静音缓冲返回 silent 元数据", async () => {
  const music = await loaded();
  music.setVolume(0.5);
  expectSilent(music.playHitEcho(0.2), "no-source");
  expect(starts).toHaveLength(0);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expectSilent(music.playHitEcho(0), "gain");
  expectSilent(music.playHitEcho(Number.NaN), "gain");
  expect(starts).toHaveLength(1);
  music.setVolume(0);
  expect(music.channelGain).toBe(0);
  expectSilent(music.playHitEcho(0.2), "muted");
  expect(starts).toHaveLength(1);
  music.setVolume(0.5);
  ctx.state = "suspended";
  expect(music.channelGain).toBe(0);
  expectSilent(music.playHitEcho(0.2), "suspended");
  ctx.state = "running";
  expect(music.channelGain).toBe(0.5);
  music.clear();
  expectSilent(music.playHitEcho(0.2), "no-buffer");
  expect(starts).toHaveLength(1);

  customChannels = makePcm(2, () => 0);
  const quiet = await loaded();
  quiet.sync(0, true);
  ctx.currentTime = 0.5;
  expectSilent(quiet.playHitEcho(0.2), "silent");
  expect(starts).toHaveLength(1);

  const noHistory = await loaded();
  noHistory.sync(0, true);
  expectSilent(noHistory.playHitEcho(0.2), "no-history");
  expect(starts).toHaveLength(1);
});

it("命中回声：快速连点淡出旧声不叠放，漂移帧不打断回声", async () => {
  const music = await loaded();
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  music.sync(500, true);
  expect(sources[1].stoppedAt).toBeUndefined();
  ctx.currentTime = 0.55;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  expect(sources).toHaveLength(3);
  expect(sources[1].stoppedAt).toBeCloseTo(0.554, 5);
  const oldGain = gains[1].gain.events;
  expect(oldGain.slice(-3)).toEqual([
    { type: "cancel", value: 0, time: 0.55 },
    { type: "set", value: 1, time: 0.55 },
    { type: "linear", value: 0, time: 0.554 },
  ]);
  expect(gains[2].gain.events[1]).toEqual({ type: "linear", value: 0.2, time: 0.551 });
  expect(gains[2].gain.events[2]).toEqual({ type: "set", value: 0.2, time: 0.558 });
  expect(gains[2].gain.events[3]?.type).toBe("exp");
  expect(gains[2].gain.events[3]?.time).toBe(0.58);
  expect(gains[2].gain.events[3]?.value).toBeCloseTo(0.2 * 0.30, 12);
  expect(gains[2].gain.events[5]).toEqual({ type: "linear", value: 0, time: 0.65 });
});

it("命中回声：公开 stopEcho 与静音会淡出在飞回声", async () => {
  const music = await loaded();
  music.setVolume(0.5);
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  const src = sources.at(-1)!;
  const gain = gains.at(-1)!;
  gain.gain.value = 0.12;
  music.stopEcho();
  expect(src.stoppedAt).toBeCloseTo(0.504, 5);
  expect(gain.gain.events.slice(-3)).toEqual([
    { type: "cancel", value: 0, time: 0.5 },
    { type: "set", value: 0.12, time: 0.5 },
    { type: "linear", value: 0, time: 0.504 },
  ]);
  music.stopEcho();
  expect(gain.gain.events.filter(e => e.type === "cancel")).toHaveLength(1);

  ctx.currentTime = 0.6;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  const src2 = sources.at(-1)!;
  music.setVolume(0);
  expect(src2.stoppedAt).toBeCloseTo(0.604, 5);
  expectSilent(music.playHitEcho(0.2), "muted");
});

it("命中回声：暂停、重对齐与清理都会停掉回声", async () => {
  const music = await loaded();
  music.sync(0, true);
  ctx.currentTime = 0.5;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  music.sync(500, false);
  expect(sources[1].stoppedAt).toBeCloseTo(0.504, 5);
  ctx.currentTime = 1;
  music.sync(500, true);
  ctx.currentTime = 1.03;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  const echoSource = sources.at(-1)!;
  music.sync(900, true);
  expect(echoSource.stoppedAt).toBeCloseTo(1.034, 5);
  ctx.currentTime = 1.5;
  expect(music.playHitEcho(0.2)).toMatchObject({ audio: "echo" });
  const cleared = sources.at(-1)!;
  music.clear();
  expect(cleared.stoppedAt).toBeCloseTo(1.504, 5);
  expect(sources).toHaveLength(6);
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

it("命中回声诊断：强/弱/回退选择、峰值能量、分析摘要与上下文同步", async () => {
  customChannels = makePcm(2, () => 0.5);
  const strongMusic = await loaded();
  strongMusic.analysis = { bpm: 123.4, segments: [] };
  strongMusic.beatsMs = [500, 900];
  strongMusic.cachedBeatmap = true;
  strongMusic.sync(0, true);
  ctx.currentTime = 1.1;
  expect(strongMusic.playHitEcho(0.2)).toMatchObject({
    audio: "echo", chosenType: "strong", candidateCount: 2, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 1100, playedStartMs: 0, chosenOccurrenceMs: 900, chosenAgeMs: 200,
    outputPeakEstimate: 0.1, analysisBpm: 123.4, beatCount: 2, beatCached: 1,
    syncDriftMs: 0, syncRestarts: 1,
  });

  customChannels = makePcm(2, () => 0.05);
  const weakMusic = await loaded();
  weakMusic.analysis = { bpm: 90, segments: [] };
  weakMusic.beatsMs = [500];
  weakMusic.cachedBeatmap = true;
  weakMusic.sync(0, true);
  ctx.currentTime = 0.7;
  expect(weakMusic.playHitEcho(0.2)).toMatchObject({
    audio: "echo", chosenType: "weak", candidateCount: 1, peak: 0.05, rms: 0.05, boost: 4,
    playheadMs: 700, playedStartMs: 0, chosenOccurrenceMs: 500, chosenAgeMs: 200,
    outputPeakEstimate: 0.04, analysisBpm: 90, beatCount: 1, beatCached: 1,
    syncDriftMs: 0, syncRestarts: 1,
  });

  customChannels = makePcm(2, () => 0.5);
  const fallbackMusic = await loaded();
  fallbackMusic.sync(0, true);
  ctx.currentTime = 0.5;
  expect(fallbackMusic.playHitEcho(0.2)).toMatchObject({
    audio: "echo", chosenType: "fallback", candidateCount: 0, peak: 0.5, rms: 0.5, boost: 1,
    playheadMs: 500, playedStartMs: 0, chosenOccurrenceMs: 400, chosenAgeMs: 100,
    outputPeakEstimate: 0.1, analysisBpm: 0, beatCount: 0, beatCached: 0,
    syncDriftMs: 0, syncRestarts: 1,
  });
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

it("命中短时增强：暂停、改音量、重对齐、停止与清理都会取消包络回到基准音量", async () => {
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
  music.stopEcho();
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.12 },
    { type: "set", value: 0.6, time: 2.12 },
  ]);

  ctx.currentTime = 2.2;
  music.playHitBoost({ boostDb: 6, boostFactor: 1.5, durationMs: 150 });
  ctx.currentTime = 2.22;
  music.clear();
  expect(gains[0]!.gain.events.slice(-2)).toEqual([
    { type: "cancel", value: 0, time: 2.22 },
    { type: "set", value: 0.6, time: 2.22 },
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

it("命中回声 silent 元数据附带有限 echoBase 与 contextState，不伪造成功字段", async () => {
  const bare = new TrainingMusic();
  expect(bare.playHitEcho(0.2)).toEqual({
    audio: "silent", gain: 0, reason: "no-buffer", echoBase: 0.2, contextState: "none",
  });
  expect(bare.playHitEcho(Number.NaN)).toEqual({
    audio: "silent", gain: 0, reason: "no-buffer", contextState: "none",
  });

  const music = await loaded();
  const silent = music.playHitEcho(0.2);
  expect(silent).toEqual({
    audio: "silent", gain: 0, reason: "no-source", echoBase: 0.2, contextState: "running",
  });
  expect(silent).not.toHaveProperty("chosenType");
  expect(silent).not.toHaveProperty("peak");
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
