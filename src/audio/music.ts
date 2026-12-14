import { ANALYZER_VERSION, beatsOf, type Analysis } from './beats';
import { isBeatMap } from '../model/music-library';
import type { BeatMap, MusicTimebase } from '../model/types';

export interface LoadOptions {
  trackId?: string;
  cached?: BeatMap | null;
  onProgress?: (fraction: number) => void;
}

/** 媒体元数据预检：只用来提前拦住明确越界的时长；取不到就交给解码后精检。 */
const PROBE_TIMEOUT_MS = 5000;
/** 预检容差：容器时长可与解码时长差约 1%（编码器补白），所以预检只拦明确越界的；
 *  0.1 s 是下限 0.2 s 的一半，909 s 是 900 s 放宽 1%，精确判定仍留给解码后精检。 */
const PRE_MIN_SEC = 0.1;
const PRE_MAX_SEC = 909;

function mediaDuration(blob: Blob, signal: AbortSignal): Promise<number | null> {
  if (typeof Audio !== 'function' || typeof URL?.createObjectURL !== 'function')
    return Promise.resolve<number | null>(null);
  let url: string;
  try {
    url = URL.createObjectURL(blob);
  } catch {
    return Promise.resolve<number | null>(null);
  }
  const audio = new Audio();
  const { promise, resolve, reject } = Promise.withResolvers<number | null>();
  const cleanup = () => {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute('src');
    // 仅摘 src 不会中止已发起的加载，load() 才会真正让元素回到 NETWORK_EMPTY。
    audio.load();
    URL.revokeObjectURL(url);
  };
  const finish = (value: number | null) => {
    cleanup();
    resolve(value);
  };
  const onAbort = () => {
    cleanup();
    reject(signal.reason);
  };
  const timer = setTimeout(() => finish(null), PROBE_TIMEOUT_MS);
  audio.preload = 'metadata';
  audio.onloadedmetadata = () =>
    finish(Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null);
  audio.onerror = () => finish(null);
  signal.addEventListener('abort', onAbort, { once: true });
  if (signal.aborted) onAbort();
  else audio.src = url;
  return promise;
}

/** 让出事件循环一帧；用于分块复制期间接收中断/失败与绘制进度。 */
function nextTick(): Promise<void> {
  return new Promise<void>(resolve => setTimeout(resolve, 0));
}

/** 分块送 Worker：一次只复制约 2 秒单声道，播放器始终持有完整缓冲。 */
async function analyze(channel: Float32Array, rate: number, frames: number, signal: AbortSignal,
  onProgress?: (fraction: number) => void): Promise<Analysis> {
  const worker = new Worker(new URL('./music.worker.ts', import.meta.url), { type: 'module' });
  /* 单一结算值 Analysis|Error：不 reject，避免共享 promise 被拒绝后无人 await 的未处理拒绝。
     abort 时 resolve(signal.reason)，随后由 throwIfAborted() 抛出用户原始 reason。 */
  const { promise, resolve } = Promise.withResolvers<Analysis | Error>();
  const onAbort = () => resolve(signal.reason);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    worker.onmessage = ({ data }) => resolve(data as Analysis);
    worker.onerror = () => resolve(new Error('音乐分析失败'));
    worker.postMessage({ type: 'start', rate });
    const chunk = Math.round(rate * 2);
    for (let at = 0; at < frames; at += chunk) {
      signal.throwIfAborted();
      const samples = channel.slice(at, Math.min(frames, at + chunk));
      worker.postMessage({ type: 'chunk', samples }, [samples.buffer]);
      // 每 10 块让出一次：整曲复制期间中断、Worker 失败与进度 UI 都能生效。
      if (at % (chunk * 10) === 0) {
        onProgress?.(at / frames);
        const outcome = await Promise.race([promise, nextTick().then(() => null)]);
        if (outcome instanceof Error) throw outcome;
        signal.throwIfAborted();
      }
    }
    worker.postMessage({ type: 'finish', frames });
    const outcome = await promise;
    if (outcome instanceof Error) throw outcome;
    signal.throwIfAborted();
    onProgress?.(1);
    return outcome;
  } finally {
    signal.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}

export class TrainingMusic {
  beatsMs: number[] = [];
  /** 未缓存时由 Worker 产出，缓存命中时直接来自拍谱。 */
  analysis: Analysis = { bpm: 0, segments: [] };
  timebase?: MusicTimebase;
  cachedBeatmap = false;
  waveform: number[] = [];
  private context?: AudioContext;
  private gain?: GainNode;
  private source?: AudioBufferSourceNode;
  private buffer?: AudioBuffer;
  private started = 0;
  private volume = 1;

  private audio() {
    if (!this.context) {
      this.context = new AudioContext();
      this.gain = this.context.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.context.destination);
    }
    return this.context;
  }

  get durationMs() { return (this.buffer?.duration ?? 0) * 1000; }

  /** 缓存键含曲目、算法版本与本次解码基准；任一不符就重算。 */
  async load(blob: Blob, signal: AbortSignal, options: LoadOptions = {}) {
    if (!blob.size || blob.size > 64 * 1024 ** 2) throw new Error('音乐为空或超过 64 MiB');
    // 解码前预检：明确超过 15 分钟的文件不先分配整段 PCM；其他问题留给解码后精检。
    const probed = await mediaDuration(blob, signal);
    signal.throwIfAborted();
    if (probed !== null && (probed < PRE_MIN_SEC || probed > PRE_MAX_SEC))
      throw new Error('请选择时长 0.2 秒至 15 分钟的音乐');
    const bytes = await blob.arrayBuffer();
    signal.throwIfAborted();
    this.clear();
    const buffer = await this.audio().decodeAudioData(bytes).catch(() => {
      throw new Error('音乐无法解码，请选择其他文件');
    });
    signal.throwIfAborted();
    if (buffer.duration < 0.2 || buffer.duration > 900) throw new Error('请选择时长 0.2 秒至 15 分钟的音乐');
    if (buffer.length * buffer.numberOfChannels * 4 > 352 * 1024 ** 2) throw new Error('音乐解码后过大，请选择较短的曲目');
    const timebase: MusicTimebase = { origin: 'pcm-start', sampleRate: buffer.sampleRate, frames: buffer.length };
    const cached = options.trackId && options.cached
      && isBeatMap(options.cached, options.trackId, ANALYZER_VERSION, timebase) ? options.cached : null;
    const channel = buffer.getChannelData(0);
    const peaks = Array<number>(72).fill(0);
    const stride = Math.max(1, Math.ceil(channel.length / (peaks.length * 64)));
    for (let i = 0; i < channel.length; i += stride) {
      const bin = Math.min(peaks.length - 1, Math.floor(i / channel.length * peaks.length));
      peaks[bin] = Math.max(peaks[bin], Math.abs(channel[i]));
    }
    this.analysis = cached
      ? { bpm: cached.segments[0]?.bpm ?? 0, segments: cached.segments }
      : await analyze(channel, buffer.sampleRate, buffer.length, signal, options.onProgress);
    signal.throwIfAborted();
    this.buffer = buffer;
    this.waveform = peaks;
    this.timebase = timebase;
    this.cachedBeatmap = !!cached;
    this.beatsMs = beatsOf(this.analysis);
  }

  private audition?: AudioBufferSourceNode;
  private offset = 0;
  private auditionStart = 0;

  get listening() { return !!this.audition; }

  listen(onEnd: () => void) {
    const ctx = this.context;
    if (!this.buffer || !ctx || !this.gain) throw new Error('音乐尚未准备好');
    if (this.audition) {
      this.offset = (ctx.currentTime - this.auditionStart) % this.buffer.duration;
      this.audition.onended = null;
      this.audition.stop();
      this.audition = undefined;
      return;
    }
    this.unlock();
    const source = this.audition = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.connect(this.gain);
    source.onended = () => {
      this.audition = undefined;
      this.offset = 0;
      onEnd();
    };
    this.auditionStart = ctx.currentTime - this.offset;
    source.start(0, this.offset);
  }

  stopPreview() {
    if (this.audition) {
      this.audition.onended = null;
      this.audition.stop();
      this.audition = undefined;
    }
    this.offset = 0;
  }

  preview(lead: number, step: number) {
    if (!this.buffer || !this.beatsMs.length) return [];
    const buffer = this.buffer;
    const beat = this.beatsMs.find((ms, i) => i % step === 0 && ms > lead) ?? this.beatsMs[0];
    const span = lead / 0.37;
    const samples = buffer.getChannelData(0);
    const bins = Array<number>(100).fill(0);
    const start = Math.round((beat - span * 0.64) * buffer.sampleRate / 1000);
    const width = Math.ceil(span * buffer.sampleRate / 1000 / bins.length);
    for (let b = 0; b < bins.length; b++) {
      const first = start + b * width;
      for (let i = Math.max(0, first); i < Math.min(samples.length, first + width); i++)
        bins[b] = Math.max(bins[b], Math.abs(samples[i]));
    }
    return bins;
  }

  // 短曲重复播放，出靶时间轴也按相同的采样长度展开。
  timeline(durationMs: number) {
    const times: number[] = [];
    if (!this.buffer || !this.beatsMs.length) return times;
    for (let start = 0; start < durationMs; start += this.buffer.duration * 1000) {
      for (const beat of this.beatsMs) {
        if (start + beat >= durationMs) break;
        times.push(Math.round(start + beat));
      }
    }
    return times;
  }

  unlock() {
    if (this.context?.state === 'suspended') void this.context.resume();
  }

  setVolume(volume: number) {
    this.volume = volume;
    if (this.gain) this.gain.gain.value = volume;
  }

  /** 音乐通道实际生效的增益；未在播放（无源）时为 0。开局后不再随外部配置变化。 */
  get channelGain() { return this.source ? this.volume : 0; }

  sync(elapsedMs: number, playing: boolean) {
    const ctx = this.context;
    if (!ctx || !this.buffer || !this.gain) return;
    const offset = elapsedMs / 1000;
    if (this.source && playing && Math.abs(ctx.currentTime - this.started - offset) < 0.065) return;
    this.source?.stop();
    this.source = undefined;
    if (!playing || ctx.state !== 'running') return;
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.loop = true;
    source.connect(this.gain);
    this.started = ctx.currentTime - offset;
    source.start(0, offset % this.buffer.duration);
    this.source = source;
  }

  clear() {
    this.stopPreview();
    this.sync(0, false);
    this.buffer = undefined;
    this.beatsMs = [];
    this.waveform = [];
    this.analysis = { bpm: 0, segments: [] };
    this.timebase = undefined;
    this.cachedBeatmap = false;
  }
}
