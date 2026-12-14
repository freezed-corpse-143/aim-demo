import { afterEach, describe, expect, it, vi } from "vitest";
import { createAudioBus } from "../../src/audio/bus";

interface PlayedSource {
  buffer: AudioBuffer | null;
  stopped: boolean;
  stopAt: number | null;
  onended: (() => void) | null;
}

function audioHarness() {
  const sources: PlayedSource[] = [];
  const gains: number[] = [];
  const fades: number[] = [];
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
      const gain = {
        gain: param,
        connect: () => { gains.push(gain.gain.value); },
      };
      return gain;
    }
    resume = async () => {};
    close = async () => {};
  }

  vi.stubGlobal("window", { AudioContext: FakeAudioContext });
  return {
    sources, gains, fades,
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
