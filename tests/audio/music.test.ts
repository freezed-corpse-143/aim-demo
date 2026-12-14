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

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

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
