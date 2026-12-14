/** 最小命中音总线：懒创建 AudioContext，内置合成 click。模块顶层不访问 window。 */

import { createVoiceLimiter } from "./limiter";
import type { LogEvent } from "../model/types";

export type AudioBusState = "unsupported" | "uninitialized" | "suspended" | "running";

export interface AudioBusStats {
  played: number;
  blocked: number;
  active: number;
}

type HitSilentReason = "muted" | "blocked" | "unavailable" | "failed";

export interface AudioBus {
  unlock(): Promise<void>;
  /** 触发一次命中音并返回实际发声或静音原因诊断。 */
  playHit(index: number): LogEvent["meta"];
  /** 淡出并停止当前命中声部（静音或退出本局时调用）。 */
  stop(): void;
  state(): AudioBusState;
  stats(): AudioBusStats;
  /** 解码导入的音频字节；内部会复制一份，避免 decodeAudioData 分离调用方的 ArrayBuffer。 */
  decodeAudioData(bytes: ArrayBuffer): Promise<AudioBuffer>;
  /** 命中样本序列；null = 使用内置合成 click。gainDb 来自归一化。 */
  setSamples(samples: readonly { buffer: AudioBuffer; gainDb: number }[] | null): void;
  dispose(): void;
}

export interface AudioBusOptions {
  /** 命中音总增益（0 即静音）；静音判断已并入，不再单独回调。 */
  getVolume: () => number;
  retriggerMs?: number;
}

const CLICK_MS = 50;
/** 指数衰减时间常数（秒）；50ms 内听感已收干。 */
const DECAY_SEC = 0.008;
const PEAK = 0.7;
/** 新声接管时旧声的淡出时长；足够短，不会盖住音乐或听成叠放。 */
const FADE_SEC = 0.012;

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
  /* 容量 2：接管瞬间新声与待淡出的旧声同时在册；旧声随即释放，常态只占 1 个名额。 */
  const limiter = createVoiceLimiter({ polyphony: 2, retriggerMs: opts.retriggerMs ?? 10 });
  let current: Voice | null = null;
  let ctx: AudioContext | null = null;
  let buffer: AudioBuffer | null = null;
  let samples: readonly { buffer: AudioBuffer; gainDb: number }[] | null = null;
  let played = 0;
  let blocked = 0;
  let disposed = false;

  /** 淡出并停止；仅 stop 可能因自然结束抛错，不吞掉自动化本身。 */
  function fadeOut(voice: Voice, context: AudioContext): void {
    const now = context.currentTime;
    const gain = voice.gain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + FADE_SEC);
    try {
      voice.source.stop(now + FADE_SEC);
    } catch {
      // 已自然结束：无需再停。
    }
  }

  function silent(reason: HitSilentReason): LogEvent["meta"] {
    return { audio: "silent", gain: 0, reason };
  }

  function playHit(index: number): LogEvent["meta"] {
    if (disposed || ctx === null || !Number.isSafeInteger(index) || index < 0) return silent("unavailable");
    if (ctx.state !== "running") return silent("blocked");
    const selectedIndex = samples && samples.length ? index % samples.length : 0;
    const selected = samples?.[selectedIndex];
    const playback = selected?.buffer ?? buffer;
    if (playback === null) return silent("unavailable");
    const volume = Math.min(1, Math.max(0, opts.getVolume()));
    if (!(volume > 0)) {
      blocked++;
      return silent("muted");
    }

    const acquired = limiter.acquire(performance.now());
    if (!acquired.ok) {
      blocked++;
      return silent("blocked");
    }

    const id = acquired.id;
    const previous = current;
    let linearGain = 0;
    try {
      const source = ctx.createBufferSource();
      source.buffer = playback;
      const gain = ctx.createGain();
      /* gainDb 本身非有限（NaN/±Inf）一律按 0 dB；换算只在成功起声的路径内进行。 */
      const gainDb = selected?.gainDb ?? 0;
      linearGain = volume * (Number.isFinite(gainDb) ? Math.pow(10, gainDb / 20) : 1);
      gain.gain.value = linearGain;
      source.connect(gain);
      gain.connect(ctx.destination);
      const voice: Voice = { id, source, gain };
      source.onended = () => {
        if (current !== voice) return;
        current = null;
        limiter.release(id);
      };
      source.start();
      current = voice;
      played++;
    } catch {
      /* 起声失败：名额归还、current 不动，旧声继续；异常不穿透到输入/渲染路径。 */
      limiter.release(id);
      return silent("failed");
    }
    /* 新声已成功发声，旧声才淡出；避免连击硬切或叠放，也不触碰音乐。 */
    if (previous !== null) {
      limiter.release(previous.id);
      fadeOut(previous, ctx);
    }
    return {
      audio: selected ? "pack" : "click",
      gain: linearGain,
      sampleIndex: selected ? selectedIndex : 0,
    };
  }

  function stop(): void {
    if (current === null || ctx === null) return;
    const voice = current;
    current = null;
    limiter.release(voice.id);
    fadeOut(voice, ctx);
  }

  function ensureContext(): AudioContext | null {
    // dispose 之后保持惰性：迟到的 decode 不再复活一个无人关闭的上下文。
    if (disposed) return null;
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
    if (current !== null) {
      try {
        current.source.stop();
      } catch {
        // 已自然结束。
      }
      current = null;
    }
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
    stop,
    state,
    stats: () => ({ played, blocked, active: current === null ? 0 : 1 }),
    decodeAudioData,
    setSamples,
    dispose,
  };
}
