import { afterEach, describe, expect, it, vi } from "vitest";
import { createAudioBus } from "../../src/audio/bus";

interface PlayedSource {
  buffer: AudioBuffer | null;
  stopped: boolean;
  stopAt: number | null;
  onended: (() => void) | null;
}

interface FakeGainNode {
  gain: {
    value: number;
    cancelScheduledValues(time: number): void;
    setValueAtTime(value: number, time: number): void;
    linearRampToValueAtTime(value: number, time: number): void;
  };
  connected: unknown[];
  disconnected: unknown[];
  connect(target: unknown): void;
  disconnect(target: unknown): void;
}

interface FakeDestination {
  node: unknown;
  track: { stopped: boolean; stop(): void };
}

function audioHarness() {
  const sources: PlayedSource[] = [];
  const gains: number[] = [];
  const fades: number[] = [];
  const gainNodes: FakeGainNode[] = [];
  const destinations: FakeDestination[] = [];
  let synthetic: AudioBuffer | null = null;
  let constructions = 0;
  let throwOnStart = false;

  class FakeAudioContext {
    constructor() { constructions++; }
    state = "running";
    sampleRate = 1000;
    currentTime = 0;
    destination = {};
    createBuffer(_channels: number, length: number): AudioBuffer {
      const buffer = { getChannelData: () => new Float32Array(length) } as unknown as AudioBuffer;
      synthetic = buffer;
      return buffer;
    }
    createBufferSource() {
      const source = {
        buffer: null as AudioBuffer | null,
        stopped: false,
        stopAt: null as number | null,
        onended: null as (() => void) | null,
        connect: () => {},
        start: () => {
          if (throwOnStart) throw new TypeError("start failed");
          sources.push(source);
        },
        stop: (at = 0) => { source.stopped = true; source.stopAt = at; },
      };
      return source;
    }
    createGain() {
      const param = {
        value: 0,
        cancelScheduledValues: () => {},
        setValueAtTime: (value: number) => { param.value = value; },
        linearRampToValueAtTime: (value: number, at: number) => { fades.push(at); param.value = value; },
      };
      const gain: FakeGainNode = {
        gain: param,
        connected: [],
        disconnected: [],
        connect: (target: unknown) => {
          gain.connected.push(target);
          gains.push(gain.gain.value);
        },
        disconnect: (target: unknown) => { gain.disconnected.push(target); },
      };
      gainNodes.push(gain);
      return gain;
    }
    createMediaStreamDestination() {
      const track = { stopped: false, stop() { track.stopped = true; } };
      const stream = { getAudioTracks: () => [track], getTracks: () => [track] };
      const node = { stream };
      destinations.push({ node, track });
      return node;
    }
    resume = async () => {};
    close = async () => {};
  }

  vi.stubGlobal("window", { AudioContext: FakeAudioContext });
  return {
    sources, gains, fades, gainNodes, destinations,
    get synthetic() { return synthetic; },
    get constructions() { return constructions; },
    set throwOnStart(value: boolean) { throwOnStart = value; },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("createAudioBus", () => {
  it("plays five imported buffers in zero-based cyclic order with their individual gains", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 0.5, retriggerMs: 0 });
    const buffers = Array.from({ length: 5 }, () => ({} as AudioBuffer));
    bus.setSamples(buffers.map((buffer, index) => ({ buffer, gainDb: index * -6 })));
    await bus.unlock();

    for (let index = 0; index < 6; index++) bus.playHit(index);

    expect(audio.sources.map((source) => source.buffer)).toEqual([...buffers, buffers[0]]);
    audio.gains.forEach((gain, index) => {
      expect(gain).toBeCloseTo(0.5 * Math.pow(10, ((index % 5) * -6) / 20));
    });
    /* 新声接管旧声：前五个淡出后停止，最后一声仍在播。 */
    expect(bus.stats()).toEqual({ played: 6, blocked: 0, active: 1 });
    expect(audio.sources.slice(0, -1).every((source) => source.stopped && source.stopAt === 0.012)).toBe(true);
    expect(audio.fades).toEqual([0.012, 0.012, 0.012, 0.012, 0.012]);
    bus.dispose();
  });

  it("reuses one imported buffer for every hit and returns to synthesized click for null", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
    const imported = {} as AudioBuffer;
    bus.setSamples([{ buffer: imported, gainDb: -6 }]);
    await bus.unlock();

    bus.playHit(0);
    bus.playHit(4);
    bus.setSamples(null);
    bus.playHit(5);

    expect(audio.sources.map((source) => source.buffer)).toEqual([imported, imported, audio.synthetic]);
    expect(audio.gains[0]).toBeCloseTo(Math.pow(10, -6 / 20));
    expect(audio.gains[1]).toBeCloseTo(Math.pow(10, -6 / 20));
    expect(audio.gains[2]).toBe(1);
    expect(bus.stats().active).toBe(1);
    bus.dispose();
  });

  it("keeps zero-volume hits silent without consuming the rapid-click gate", async () => {
    const audio = audioHarness();
    let volume = 0;
    const bus = createAudioBus({ getVolume: () => volume, retriggerMs: 1_000_000 });
    await bus.unlock();

    bus.playHit(0);
    bus.playHit(1);
    volume = 1;
    bus.playHit(2);
    bus.playHit(3);

    expect(audio.sources.map((source) => source.buffer)).toEqual([audio.synthetic]);
    expect(bus.stats()).toEqual({ played: 1, blocked: 3, active: 1 });
    bus.dispose();
  });

  it("拦截时（音量归零）不截断已有声，下一次成功命中才淡出", async () => {
    const audio = audioHarness();
    let volume = 1;
    const bus = createAudioBus({ getVolume: () => volume, retriggerMs: 0 });
    await bus.unlock();

    bus.playHit(0);
    const first = audio.sources[0]!;
    volume = 0;
    bus.playHit(1);
    expect(first.stopped).toBe(false);
    volume = 1;
    bus.playHit(2);
    expect(first.stopped).toBe(true);
    expect(first.stopAt).toBeCloseTo(0.012);
    expect(bus.stats()).toEqual({ played: 2, blocked: 1, active: 1 });
    bus.dispose();
  });

  it("旧声自然结束的 onended 不清掉新声，新声结束才释放", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
    await bus.unlock();

    bus.playHit(0);
    bus.playHit(1);
    const [first, second] = audio.sources as [PlayedSource, PlayedSource];

    first.onended?.();
    expect(second.stopped).toBe(false);
    expect(bus.stats()).toEqual({ played: 2, blocked: 0, active: 1 });

    second.onended?.();
    expect(bus.stats()).toEqual({ played: 2, blocked: 0, active: 0 });

    bus.playHit(2);
    expect(audio.sources).toHaveLength(3);
    bus.dispose();
  });
});

it("dispose 后迟到的解码请求不复活 AudioContext", async () => {
  const audio = audioHarness();
  const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
  await bus.unlock();
  expect(audio.constructions).toBe(1);

  bus.dispose();
  await expect(bus.decodeAudioData(new ArrayBuffer(8))).rejects.toThrow("AudioContext 不可用");
  expect(audio.constructions).toBe(1);
});

it("acquire 后 start 抛错：释放名额且旧声继续，下一次命中正常", async () => {
  const audio = audioHarness();
  const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
  await bus.unlock();
  bus.playHit(0);
  const first = audio.sources[0]!;

  audio.throwOnStart = true;
  expect(() => bus.playHit(1)).not.toThrow();
  expect(() => bus.playHit(2)).not.toThrow();
  expect(first.stopped).toBe(false);
  expect(bus.stats()).toEqual({ played: 1, blocked: 0, active: 1 });

  audio.throwOnStart = false;
  bus.playHit(3);
  expect(bus.stats()).toEqual({ played: 2, blocked: 0, active: 1 });
  bus.dispose();
});

describe("playHit 诊断与停止", () => {
  it("返回实际发声增益与零基样本序号；合成 click 报 click", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 0.5, retriggerMs: 0 });
    const buffers = Array.from({ length: 5 }, () => ({} as AudioBuffer));
    bus.setSamples(buffers.map((buffer, index) => ({ buffer, gainDb: index === 1 ? -6 : 0 })));
    await bus.unlock();

    expect(bus.playHit(0)).toEqual({ audio: "pack", gain: 0.5, sampleIndex: 0 });
    const second = bus.playHit(6);
    expect(second).toMatchObject({ audio: "pack", sampleIndex: 1 });
    expect(second?.gain).toBeCloseTo(0.5 * Math.pow(10, -6 / 20));
    bus.setSamples(null);
    expect(bus.playHit(4)).toEqual({ audio: "click", gain: 0.5, sampleIndex: 0 });
    bus.dispose();
  });

  it("静音、限流、不可用与起声失败都返回带原因的静音诊断", async () => {
    const audio = audioHarness();
    let volume = 0;
    const bus = createAudioBus({ getVolume: () => volume, retriggerMs: 1_000_000 });
    expect(bus.playHit(0)).toEqual({ audio: "silent", gain: 0, reason: "unavailable" });
    await bus.unlock();
    expect(bus.playHit(0)).toEqual({ audio: "silent", gain: 0, reason: "muted" });
    volume = 1;
    expect(bus.playHit(1)).toMatchObject({ audio: "click" });
    expect(bus.playHit(2)).toEqual({ audio: "silent", gain: 0, reason: "blocked" });
    bus.dispose();
    expect(bus.playHit(3)).toEqual({ audio: "silent", gain: 0, reason: "unavailable" });

    const failingAudio = audioHarness();
    failingAudio.throwOnStart = true;
    const failingBus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
    await failingBus.unlock();
    expect(failingBus.playHit(0)).toEqual({ audio: "silent", gain: 0, reason: "failed" });
    expect(failingBus.stats()).toEqual({ played: 0, blocked: 0, active: 0 });
    failingBus.dispose();
  });

  it("stop 淡出当前长音效并释放声部，下一次命中正常发声", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
    const long = {} as AudioBuffer;
    bus.setSamples([{ buffer: long, gainDb: 0 }]);
    await bus.unlock();

    bus.playHit(0);
    const first = audio.sources[0]!;
    expect(bus.stats().active).toBe(1);
    bus.stop();
    expect(first.stopped).toBe(true);
    expect(first.stopAt).toBeCloseTo(0.012);
    expect(audio.fades).toEqual([0.012]);
    expect(bus.stats()).toEqual({ played: 1, blocked: 0, active: 0 });

    bus.stop();
    expect(bus.playHit(0)).toMatchObject({ audio: "pack", sampleIndex: 0 });
    expect(bus.stats()).toEqual({ played: 2, blocked: 0, active: 1 });
    bus.dispose();
  });

  it("录制抽头捕获已有与后续命中声部增益，停止时断开并停止输出轨", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
    await bus.unlock();

    bus.playHit(0);
    const existing = audio.gainNodes.at(-1)!;
    expect(existing.connected).toHaveLength(1);

    const track = bus.createRecordingTrack();
    expect(track).not.toBeNull();
    expect(audio.destinations).toHaveLength(1);
    const dest = audio.destinations[0]!;
    expect(bus.createRecordingTrack()).toBe(track);
    expect(existing.connected).toContain(dest.node);
    expect(existing.connected).toHaveLength(2);

    bus.playHit(1);
    const future = audio.gainNodes.at(-1)!;
    expect(future.connected).toContain(dest.node);
    expect(future.connected).toHaveLength(2);

    bus.stopRecordingCapture();
    expect(dest.track.stopped).toBe(true);
    expect(existing.disconnected).toContain(dest.node);
    expect(future.disconnected).toContain(dest.node);

    bus.playHit(2);
    const after = audio.gainNodes.at(-1)!;
    expect(after.connected).not.toContain(dest.node);
    expect(after.connected).toHaveLength(1);
    bus.dispose();
  });
});

it("非法增益不抛错：NaN/±Inf 一致回落 0 dB", async () => {
  const audio = audioHarness();
  const bus = createAudioBus({ getVolume: () => 1, retriggerMs: 0 });
  const imported = {} as AudioBuffer;
  await bus.unlock();

  bus.setSamples([{ buffer: imported, gainDb: Number.NaN }]);
  expect(() => bus.playHit(0)).not.toThrow();
  expect(audio.gains.at(-1)).toBe(1);

  bus.setSamples([{ buffer: imported, gainDb: Number.POSITIVE_INFINITY }]);
  expect(() => bus.playHit(1)).not.toThrow();
  expect(audio.gains.at(-1)).toBe(1);

  bus.setSamples([{ buffer: imported, gainDb: Number.NEGATIVE_INFINITY }]);
  expect(() => bus.playHit(2)).not.toThrow();
  expect(audio.gains.at(-1)).toBe(1);
  bus.dispose();
});
