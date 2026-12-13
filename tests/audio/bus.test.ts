import { afterEach, describe, expect, it, vi } from "vitest";
import { createAudioBus } from "../../src/audio/bus";

interface PlayedSource {
  buffer: AudioBuffer | null;
  stopped: boolean;
}

function audioHarness() {
  const sources: PlayedSource[] = [];
  const gains: number[] = [];
  let synthetic: AudioBuffer | null = null;

  class FakeAudioContext {
    state = "running";
    sampleRate = 1000;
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
        onended: null as (() => void) | null,
        connect: () => {},
        start: () => { sources.push(source); },
        stop: () => { source.stopped = true; },
      };
      return source;
    }
    createGain() {
      const gain = {
        gain: { value: 0 },
        connect: () => { gains.push(gain.gain.value); },
      };
      return gain;
    }
    resume = async () => {};
    close = async () => {};
  }

  vi.stubGlobal("window", { AudioContext: FakeAudioContext });
  return { sources, gains, get synthetic() { return synthetic; } };
}

afterEach(() => vi.unstubAllGlobals());

describe("createAudioBus", () => {
  it("plays five imported buffers in zero-based cyclic order with their individual gains", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 0.5, isMuted: () => false, retriggerMs: 0 });
    const buffers = Array.from({ length: 5 }, () => ({} as AudioBuffer));
    bus.setSamples(buffers.map((buffer, index) => ({ buffer, gainDb: index * -6 })));
    await bus.unlock();

    for (let index = 0; index < 6; index++) bus.playHit(index);

    expect(audio.sources.map((source) => source.buffer)).toEqual([...buffers, buffers[0]]);
    audio.gains.forEach((gain, index) => {
      expect(gain).toBeCloseTo(0.5 * Math.pow(10, ((index % 5) * -6) / 20));
    });
    expect(bus.stats()).toEqual({ played: 6, blocked: 0, active: 4 });
    expect(audio.sources.slice(0, 2).every((source) => source.stopped)).toBe(true);
    bus.dispose();
  });

  it("reuses one imported buffer for every hit and returns to synthesized click for null", async () => {
    const audio = audioHarness();
    const bus = createAudioBus({ getVolume: () => 1, isMuted: () => false, retriggerMs: 0 });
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
    bus.dispose();
  });

  it("keeps muted and zero-volume hits silent without consuming the rapid-click gate", async () => {
    const audio = audioHarness();
    let muted = true;
    let volume = 1;
    const bus = createAudioBus({ getVolume: () => volume, isMuted: () => muted, retriggerMs: 1_000_000 });
    await bus.unlock();

    bus.playHit(0);
    muted = false;
    volume = 0;
    bus.playHit(1);
    volume = 1;
    bus.playHit(2);
    bus.playHit(3);

    expect(audio.sources.map((source) => source.buffer)).toEqual([audio.synthetic]);
    expect(bus.stats()).toEqual({ played: 1, blocked: 3, active: 1 });
    bus.dispose();
  });
});
