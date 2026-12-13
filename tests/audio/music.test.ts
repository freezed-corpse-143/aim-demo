import { afterEach, expect, it, vi } from "vitest";
import { TrainingMusic } from "../../src/audio/music";

const starts: { offset: number; loop: boolean }[] = [];
let stops = 0;

class FakeContext {
  currentTime = 0;
  state = "running";
  destination = {};
  createGain() { return { gain: { value: 1 }, connect() {} }; }
  createBufferSource() {
    const node = {
      buffer: null as unknown, loop: false, connect() {},
      start: (_when: number, offset = 0) => starts.push({ offset, loop: node.loop }),
      stop: () => { stops++; },
    };
    return node;
  }
  decodeAudioData() {
    const data = new Float32Array(96000);
    return Promise.resolve({ duration: 2, length: 96000, numberOfChannels: 1, sampleRate: 48000,
      getChannelData: () => data });
  }
  close() {}
}
let ctx: FakeContext;

afterEach(() => vi.unstubAllGlobals());

async function loaded() {
  starts.length = 0;
  stops = 0;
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
