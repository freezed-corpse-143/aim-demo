/** 最小命中音总线：懒创建 AudioContext，内置合成 click。模块顶层不访问 window。 */

import { createVoiceLimiter } from "./limiter";

export type AudioBusState = "unsupported" | "uninitialized" | "suspended" | "running";

export interface AudioBusStats {
  played: number;
  blocked: number;
  active: number;
}

export interface AudioBus {
  unlock(): Promise<void>;
  playHit(index: number): void;
  state(): AudioBusState;
  stats(): AudioBusStats;
  /** 解码导入的音频字节；内部会复制一份，避免 decodeAudioData 分离调用方的 ArrayBuffer。 */
  decodeAudioData(bytes: ArrayBuffer): Promise<AudioBuffer>;
  /** 命中样本序列；null = 使用内置合成 click。gainDb 来自归一化。 */
  setSamples(samples: readonly { buffer: AudioBuffer; gainDb: number }[] | null): void;
  dispose(): void;
}

export interface AudioBusOptions {
  getVolume: () => number;
  isMuted: () => boolean;
  polyphony?: number;
  retriggerMs?: number;
}

const CLICK_MS = 50;
/** 指数衰减时间常数（秒）；50ms 内听感已收干。 */
const DECAY_SEC = 0.008;
const PEAK = 0.7;

interface Voice {
  id: string;
  source: AudioBufferSourceNode;
  gain: GainNode;
}

function audioCtor(): typeof AudioContext | null {
  if (typeof window === "undefined") return null;
  const ctor = window.AudioContext;
  return typeof ctor === "function" ? ctor : null;
}

function synthClick(ctx: AudioContext): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.round((sampleRate * CLICK_MS) / 1000));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  const decay = sampleRate * DECAY_SEC;
  let seed = 0x9e3779b9;
  for (let i = 0; i < length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = (seed / 0xffffffff) * 2 - 1;
    data[i] = noise * Math.exp(-i / decay) * PEAK;
  }
  return buffer;
}

export function createAudioBus(opts: AudioBusOptions): AudioBus {
  const limiter = createVoiceLimiter({
    polyphony: opts.polyphony ?? 4,
    retriggerMs: opts.retriggerMs ?? 10,
  });
  const voices = new Map<string, Voice>();
  let ctx: AudioContext | null = null;
  let buffer: AudioBuffer | null = null;
  let samples: readonly { buffer: AudioBuffer; gainDb: number }[] | null = null;
  let played = 0;
  let blocked = 0;
  let disposed = false;

  function stealOldest(): void {
    const oldest = voices.values().next();
    if (oldest.done) return;
    const voice = oldest.value;
    voices.delete(voice.id);
    limiter.release(voice.id);
    try {
      voice.source.stop();
    } catch {
      // 已停止的声部再 stop 会抛 InvalidStateError，抢声时忽略。
    }
  }

  function playHit(index: number): void {
    if (disposed || ctx === null || ctx.state !== "running" || !Number.isSafeInteger(index) || index < 0) return;
    const selected = samples?.[index % samples.length];
    const playback = selected?.buffer ?? buffer;
    if (playback === null) return;
    const volume = Math.min(1, Math.max(0, opts.getVolume()));
    if (opts.isMuted() || !(volume > 0)) {
      blocked++;
      return;
    }

    const tMs = performance.now();
    let acquired = limiter.acquire(tMs);
    if (!acquired.ok && acquired.reason === "full") {
      stealOldest();
      acquired = limiter.acquire(tMs);
    }
    if (!acquired.ok) {
      blocked++;
      return;
    }

    const id = acquired.id;
    const source = ctx.createBufferSource();
    source.buffer = playback;
    const gain = ctx.createGain();
    gain.gain.value = volume * (selected === undefined ? 1 : Math.pow(10, selected.gainDb / 20));
    source.connect(gain);
    gain.connect(ctx.destination);
    const voice: Voice = { id, source, gain };
    voices.set(id, voice);
    source.onended = () => {
      if (voices.get(id) !== voice) return;
      voices.delete(id);
      limiter.release(id);
    };
    source.start();
    played++;
  }

  function ensureContext(): AudioContext | null {
    if (ctx !== null) return ctx;
    const Ctor = audioCtor();
    if (Ctor === null) return null;
    try {
      const created = new Ctor();
      buffer = synthClick(created);
      ctx = created;
      return created;
    } catch {
      return null;
    }
  }

  async function decodeAudioData(bytes: ArrayBuffer): Promise<AudioBuffer> {
    const context = ensureContext();
    if (context === null) throw new Error("AudioContext 不可用");
    return context.decodeAudioData(bytes.slice(0));
  }

  function setSamples(next: readonly { buffer: AudioBuffer; gainDb: number }[] | null): void {
    samples = next;
  }

  async function unlock(): Promise<void> {
    if (disposed) return;
    const Ctor = audioCtor();
    if (Ctor === null) return;
    try {
      if (ctx === null) {
        const created = new Ctor();
        buffer = synthClick(created);
        ctx = created;
      }
      if (ctx.state !== "running") await ctx.resume();
    } catch {
      // 浏览器拒绝启动（无用户手势等）时保持未初始化/挂起，由 state() 暴露。
    }
  }

  function state(): AudioBusState {
    if (disposed) return "uninitialized";
    if (ctx === null) return audioCtor() === null ? "unsupported" : "uninitialized";
    return ctx.state === "running" ? "running" : "suspended";
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const voice of voices.values()) {
      try {
        voice.source.stop();
      } catch {
        // 同 stealOldest。
      }
    }
    voices.clear();
    limiter.reset();
    const closing = ctx;
    ctx = null;
    buffer = null;
    samples = null;
    if (closing !== null) void closing.close().catch(() => {});
  }

  return {
    unlock,
    playHit,
    state,
    stats: () => ({ played, blocked, active: voices.size }),
    decodeAudioData,
    setSamples,
    dispose,
  };
}
