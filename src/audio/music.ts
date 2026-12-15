import { ANALYZER_VERSION, beatsOf, type Analysis } from './beats';
import { isBeatMap } from '../model/music-library';
import type { BeatMap, LogEvent, MusicTimebase } from '../model/types';
import { capMusicBoost, type HitContextDiagnostics } from './hit-gain';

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

/** 命中回声：从最近已完整播放的拍点起播，带少量预卷与约 120 ms 包络。 */
const ECHO_DURATION_MS = 120;
/** 拍点前预卷，容忍拍点检测的几毫秒漂移；不得早于本局已播放历史。 */
const ECHO_PREROLL_MS = 4;
/** 拍点后至少有这么多已播放历史才视为“完整拍点”，避免把刚起拍的当前拍当历史。 */
const ECHO_ONSET_REQUIRED_MS = 120;
/** 无可用拍点/首拍前的有界近期历史回退（只取实际播放过的部分）。 */
const ECHO_FALLBACK_MS = 100;
/** 近期音乐上下文上限：长空档后不翻出很久以前的拍点。 */
const ECHO_MAX_BEAT_AGE_MS = 2500;
/** 每次命中最多评估的最近拍点个数，保证采样工作有界。 */
const ECHO_MAX_BEAT_CANDIDATES = 4;
/** 1 ms 线性起音；8 ms 满幅保持；30 ms 快降到 30%；尾段到 (duration−8 ms) 的 1%，再 8 ms 线性收尾。 */
const ECHO_ATTACK_SEC = 0.001;
const ECHO_HOLD_END_SEC = 0.008;
const ECHO_FAST_END_SEC = 0.030;
const ECHO_FAST_RATIO = 0.30;
const ECHO_RELEASE_SEC = 0.008;
/** 指数斜坡不能到 0：先衰减 40 dB，再用短线性斜坡收到 0。 */
const ECHO_FLOOR_RATIO = 0.01;
const ECHO_RETRIGGER_FADE_SEC = 0.004;
/** 低于该峰值视为静音/近静音：跳过候选且绝不放大。 */
const ECHO_SILENT_PEAK = 0.004;
/** 弱片段阈值：峰值低于 0.25 时最多提升 4 倍，同时输出采样峰值不超过传入增益。 */
const ECHO_WEAK_PEAK = 0.25;
const ECHO_MAX_BOOST = 4;
/** 新一轮/回跳判定容差：暂停恢复的 elapsed 不会倒退，只有明显回退才清空本局历史。 */
const ROUND_RESET_TOLERANCE_MS = 1;
/** 命中短时增强包络：约 5 ms 起音、25 ms 保持，其余时间指数回到基准音量。 */
const BOOST_ATTACK_SEC = 0.005;
const BOOST_HOLD_SEC = 0.025;

export interface HitBoostOptions {
  /** 请求增益（dB）。 */
  boostDb: number;
  /** 已按命中音量/静音缩放后的请求倍数（>1 才增强）。 */
  boostFactor: number;
  /** 总持续时长（ms）。 */
  durationMs: number;
}

interface BoostEnvelope {
  base: number;
  target: number;
  start: number;
  attackEnd: number;
  holdEnd: number;
  end: number;
}

interface BeatOccurrence {
  /** 拍点在原曲缓冲中的时间戳（ms）。 */
  beatMs: number;
  /** 本局循环时间轴上的实际发生时间（ms）。 */
  occurrenceMs: number;
}

interface EchoCandidate {
  beatMs?: number;
  offsetMs: number;
  durationMs: number;
  peak: number;
  rms: number;
  /** 本局时间轴上的拍点发生时间；回退时为片段起点。 */
  occurrenceMs: number;
  type: 'strong' | 'weak' | 'fallback';
}

interface FragmentEnergy {
  peak: number;
  rms: number;
}

function upperBound(sorted: readonly number[], value: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function wrapMs(value: number, durationMs: number): number {
  const wrapped = value % durationMs;
  return wrapped < 0 ? wrapped + durationMs : wrapped;
}

function roundTo(value: number, digits: number): number {
  if (!Number.isFinite(value)) return value;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** 保留有效数字，避免日志里出现 Float32 尾数噪声。 */
function roundSignificant(value: number, digits = 6): number {
  if (!Number.isFinite(value) || value === 0) return value;
  const factor = 10 ** (digits - 1 - Math.floor(Math.log10(Math.abs(value))));
  return Math.round(value * factor) / factor;
}

/** 只读候选片段（≤120 ms）的实际采样峰值与 RMS；合并所有声道，不复制整曲。 */
function measureFragment(buffer: AudioBuffer, startMs: number, durationMs: number): FragmentEnergy {
  const rate = buffer.sampleRate;
  const length = buffer.length;
  if (!(rate > 0) || !(length > 0)) return { peak: 0, rms: 0 };
  const channels = Math.max(1, buffer.numberOfChannels);
  const frames = Math.max(1, Math.min(length, Math.round(durationMs * rate / 1000)));
  const base = ((Math.round(startMs * rate / 1000) % length) + length) % length;
  let peak = 0;
  let sumSq = 0;
  for (let ch = 0; ch < channels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < frames; i++) {
      let idx = base + i;
      if (idx >= length) idx %= length;
      const v = data[idx] ?? 0;
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v;
    }
  }
  return { peak, rms: Math.sqrt(sumSq / (frames * channels)) };
}

/** 弱片段最多 4 倍，且 peak × scheduled ≤ 传入增益（保持相对音乐 −9 dB 的输出峰值上限）。 */
function echoScheduledGain(gain: number, peak: number): number {
  if (!(peak > 0)) return gain;
  const boosted = peak < ECHO_WEAK_PEAK ? gain * ECHO_MAX_BOOST : gain;
  return Math.min(boosted, gain / peak);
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
  private echo?: { source: AudioBufferSourceNode; gain: GainNode };
  private recordDest: MediaStreamAudioDestinationNode | null = null;
  private recordNodes = new Set<AudioNode>();
  /** 本局（同一首曲目）实际播放过的时间轴范围，暂停/恢复保留、重开/换曲清空。 */
  private roundActive = false;
  private roundStartMs = 0;
  private playedMaxMs = 0;
  private syncDriftRawMs = 0;
  private syncRestartsCount = 0;
  /** 当前（或最后一次）短时增强包络；用于重触发时连续衔接当前增益。 */
  private boostState?: BoostEnvelope;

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

  /** 连续播放时某一局音乐窗口 [baseMs, baseMs+durationMs) 内的实际拍点，返回相对 baseMs 的毫秒。 */
  timelineWindow(baseMs: number, durationMs: number): number[] {
    const times: number[] = [];
    if (!this.buffer || !this.beatsMs.length || !(durationMs > 0) || !Number.isFinite(baseMs)) return times;
    const trackMs = this.buffer.duration * 1000;
    if (!(trackMs > 0)) return times;
    const base = Math.max(0, baseMs);
    const end = base + durationMs;
    const firstCycle = Math.floor(base / trackMs);
    for (let cycle = firstCycle; cycle * trackMs < end; cycle++) {
      const cycleStart = cycle * trackMs;
      for (const beat of this.beatsMs) {
        const occurrence = cycleStart + beat;
        if (occurrence < base) continue;
        if (occurrence >= end) break;
        const relative = Math.round(occurrence - base);
        if (relative < durationMs) times.push(relative);
      }
    }
    return times;
  }

  unlock() {
    if (this.context?.state === 'suspended') void this.context.resume();
  }

  setVolume(volume: number) {
    const now = this.context?.currentTime ?? 0;
    this.volume = volume;
    if (this.gain) {
      if (this.boostState) {
        this.boostState = undefined;
        this.gain.gain.cancelScheduledValues(now);
        this.gain.gain.setValueAtTime(volume, now);
      }
      this.gain.gain.value = volume;
    }
    if (!(volume > 0)) this.stopEcho();
  }

  /** 取消未结束的短时增强并把音乐增益落回当前基准音量。 */
  private cancelHitBoost(now: number): void {
    const gain = this.gain;
    const state = this.boostState;
    this.boostState = undefined;
    if (!gain || !state || !(now < state.end)) return;
    gain.gain.cancelScheduledValues(now);
    gain.gain.setValueAtTime(this.volume, now);
  }

  /** 按已调度包络计算 now 时刻的音乐增益，供重触发连续衔接（无状态或已结束取基准音量）。 */
  private boostValueAt(now: number): number {
    const state = this.boostState;
    if (!state || now >= state.end) return this.volume;
    if (now <= state.attackEnd) {
      const span = state.attackEnd - state.start;
      const progress = span > 0 ? Math.max(0, (now - state.start) / span) : 1;
      return state.base + (state.target - state.base) * progress;
    }
    if (now < state.holdEnd) return state.target;
    const span = state.end - state.holdEnd;
    const progress = span > 0 ? Math.max(0, Math.min(1, (now - state.holdEnd) / span)) : 1;
    return state.target * Math.pow(state.base / state.target, progress);
  }

  /** 公开给静音/停止等外部切换使用：立即取消短时增强，音乐回到基准音量。 */
  stopHitBoost(now = this.context?.currentTime ?? 0): void {
    this.cancelHitBoost(now);
  }

  /** 本局/曲目播放推进；明显回退视为新一轮或回跳，清空旧历史。 */
  private advancePlayed(sessionMs: number): void {
    if (!this.roundActive || sessionMs < this.playedMaxMs - ROUND_RESET_TOLERANCE_MS) {
      this.roundActive = true;
      this.roundStartMs = Math.max(0, sessionMs);
      this.playedMaxMs = Math.max(0, sessionMs);
      this.syncDriftRawMs = 0;
      this.syncRestartsCount = 0;
    } else if (sessionMs > this.playedMaxMs) {
      this.playedMaxMs = sessionMs;
    }
  }

  /** 本局循环时间轴上已完整播放过的最近拍点（新到旧，限次有界，不扫描全曲）。 */
  private recentBeatOccurrences(playheadMs: number, playedStartMs: number): BeatOccurrence[] {
    const buffer = this.buffer;
    const beats = this.beatsMs;
    const result: BeatOccurrence[] = [];
    if (!buffer || beats.length === 0) return result;
    const durationMs = buffer.duration * 1000;
    if (!(durationMs > 0)) return result;
    const upperMs = playheadMs - ECHO_ONSET_REQUIRED_MS + 1e-6;
    const lowerMs = Math.max(playedStartMs, playheadMs - ECHO_MAX_BEAT_AGE_MS);
    if (upperMs < lowerMs) return result;
    let cycle = Math.floor(upperMs / durationMs);
    if (cycle < 0) return result;
    let localUpper = upperMs - cycle * durationMs;
    for (let guard = 0; guard < 64 && result.length < ECHO_MAX_BEAT_CANDIDATES; guard++) {
      const idx = upperBound(beats, localUpper);
      for (let i = idx - 1; i >= 0 && result.length < ECHO_MAX_BEAT_CANDIDATES; i--) {
        const beatMs = beats[i]!;
        const occurrenceMs = cycle * durationMs + beatMs;
        if (occurrenceMs < lowerMs) return result;
        result.push({ beatMs, occurrenceMs });
      }
      if (cycle === 0) break;
      cycle--;
      const lastBeat = beats[beats.length - 1]!;
      if (cycle * durationMs + lastBeat < lowerMs) break;
      localUpper = durationMs;
    }
    return result;
  }

  /** 只读上下文与同步诊断，供 main 附到所有命中音路由。 */
  get contextDiagnostics(): HitContextDiagnostics {
    const ctx = this.context;
    const num = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0;
    return {
      contextState: ctx ? ctx.state : 'none',
      sampleRate: num(ctx?.sampleRate),
      baseLatencyMs: roundTo(num(ctx?.baseLatency) * 1000, 2),
      outputLatencyMs: roundTo(num(ctx?.outputLatency) * 1000, 2),
      hasSource: this.source ? 1 : 0,
      syncDriftMs: roundTo(this.syncDriftRawMs, 1),
      syncRestarts: this.syncRestartsCount,
    };
  }

  /** 音乐通道实际生效的增益；无源或上下文挂起（并未出声）时为 0。开局后不再随外部配置变化。 */
  get channelGain() { return this.source && this.context?.state === 'running' ? this.volume : 0; }

  /** 录制抽头：同时捕获音乐增益（含短时增强）与回声声部；假对象缺可选 API 时降级。 */
  private connectRecording(node: AudioNode): void {
    if (this.recordDest === null) return;
    try {
      node.connect(this.recordDest);
      this.recordNodes.add(node);
    } catch {
      // 抽头失败不影响正常播放。
    }
  }

  private disconnectRecording(node: AudioNode): void {
    const dest = this.recordDest;
    this.recordNodes.delete(node);
    if (dest === null) return;
    try {
      node.disconnect(dest);
    } catch {
      // 已断开或假节点没有 disconnect：忽略。
    }
  }

  /** 创建/复用录制输出节点，返回可加入录像 MediaStream 的音轨。 */
  createRecordingTrack(): MediaStreamTrack | null {
    const ctx = this.context;
    if (!ctx) return null;
    if (this.recordDest !== null) return this.recordDest.stream.getAudioTracks()[0] ?? null;
    const context = ctx as AudioContext & {
      createMediaStreamDestination?: () => MediaStreamAudioDestinationNode;
    };
    if (typeof context.createMediaStreamDestination !== 'function') return null;
    try {
      this.recordDest = context.createMediaStreamDestination();
      if (this.gain) this.connectRecording(this.gain);
      if (this.echo) this.connectRecording(this.echo.gain);
      return this.recordDest.stream.getAudioTracks()[0] ?? null;
    } catch {
      this.recordDest = null;
      return null;
    }
  }

  /** 断开全部录制抽头并停止输出轨。 */
  stopRecordingCapture(): void {
    const dest = this.recordDest;
    this.recordDest = null;
    if (dest !== null) {
      for (const node of this.recordNodes) {
        try {
          node.disconnect(dest);
        } catch {
          // 同上。
        }
      }
      try {
        for (const track of dest.stream.getTracks()) track.stop();
      } catch {
        // 轨道已停止。
      }
    }
    this.recordNodes.clear();
  }

  /** 立即用短淡出停掉当前回声；集成静音时可直接无参调用。 */
  stopEcho(now = this.context?.currentTime ?? 0): void {
    this.cancelHitBoost(now);
    const echo = this.echo;
    this.echo = undefined;
    if (!echo) return;
    this.disconnectRecording(echo.gain);
    echo.source.onended = null;
    // 取消斜坡会改变当前值，先记住当前增益再淡出。
    const held = echo.gain.gain.value;
    echo.gain.gain.cancelScheduledValues(now);
    echo.gain.gain.setValueAtTime(held, now);
    echo.gain.gain.linearRampToValueAtTime(0, now + ECHO_RETRIGGER_FADE_SEC);
    try {
      echo.source.stop(now + ECHO_RETRIGGER_FADE_SEC);
    } catch {
      // 已自然结束或已停止：无需再停。
    }
  }

  /**
   * 由当前曲目缓冲立即重放最近已完整播放的拍点（带少量预卷），无可用拍点时回退
   * 有界近期历史。gain 是调用方给出的绝对线性增益上限，不再乘音乐通道增益。
   */
  playHitEcho(gain: number): NonNullable<LogEvent['meta']> {
    const ctx = this.context;
    const silent = (reason: string): NonNullable<LogEvent['meta']> => {
      const meta: NonNullable<LogEvent['meta']> = { audio: 'silent', gain: 0, reason };
      if (Number.isFinite(gain)) meta.echoBase = gain;
      meta.contextState = ctx ? ctx.state : 'none';
      return meta;
    };
    const buffer = this.buffer;
    if (!ctx || !buffer || !this.gain) return silent('no-buffer');
    if (ctx.state !== 'running') return silent('suspended');
    if (!this.source) return silent('no-source');
    if (!(this.volume > 0)) return silent('muted');
    if (!Number.isFinite(gain) || !(gain > 0)) return silent('gain');
    const now = ctx.currentTime;
    const durationMs = buffer.duration * 1000;
    if (!(durationMs > 0)) return silent('no-buffer');
    const position = now - this.started;
    if (!(position > 0) || !this.roundActive) return silent('no-history');
    const playheadMs = position * 1000;
    const playedStartMs = this.roundStartMs;
    if (!(playheadMs > playedStartMs)) return silent('no-history');

    let weak: EchoCandidate | null = null;
    let strong: EchoCandidate | null = null;
    let strongRms = -1;
    const occurrences = this.recentBeatOccurrences(playheadMs, playedStartMs);
    for (const occurrence of occurrences) {
      const startMs = Math.max(playedStartMs, occurrence.occurrenceMs - ECHO_PREROLL_MS);
      const sliceMs = Math.min(ECHO_DURATION_MS, playheadMs - startMs);
      if (!(sliceMs > 0)) continue;
      const offsetMs = wrapMs(startMs, durationMs);
      const energy = measureFragment(buffer, offsetMs, sliceMs);
      if (energy.peak < ECHO_SILENT_PEAK) continue;
      const candidate: EchoCandidate = {
        beatMs: occurrence.beatMs,
        offsetMs,
        durationMs: sliceMs,
        peak: energy.peak,
        rms: energy.rms,
        occurrenceMs: occurrence.occurrenceMs,
        type: energy.peak >= ECHO_WEAK_PEAK ? 'strong' : 'weak',
      };
      if (energy.peak >= ECHO_WEAK_PEAK) {
        // 最多 4 个候选全部评估：取 120 ms 片段 RMS 最强的强拍；平手保留先遇到的最新拍。
        if (!strong || energy.rms > strongRms) {
          strong = candidate;
          strongRms = energy.rms;
        }
      } else {
        // 无强拍时沿用当前语义：保留最近的弱拍。
        weak ??= candidate;
      }
    }
    let chosen = strong ?? weak;
    if (!chosen) {
      const sliceMs = Math.min(ECHO_DURATION_MS, ECHO_FALLBACK_MS, playheadMs - playedStartMs);
      if (!(sliceMs > 0)) return silent('no-history');
      const startMs = playheadMs - sliceMs;
      const offsetMs = wrapMs(startMs, durationMs);
      const energy = measureFragment(buffer, offsetMs, sliceMs);
      if (energy.peak < ECHO_SILENT_PEAK) return silent('silent');
      chosen = {
        offsetMs,
        durationMs: sliceMs,
        peak: energy.peak,
        rms: energy.rms,
        occurrenceMs: startMs,
        type: 'fallback',
      };
    }
    const peakGain = echoScheduledGain(gain, chosen.peak);
    const floor = Math.fround(peakGain * ECHO_FLOOR_RATIO);
    const fastValue = peakGain * ECHO_FAST_RATIO;
    if (!(peakGain > 0) || !(floor > 0) || !(fastValue > floor)) return silent('gain');
    const durationSec = chosen.durationMs / 1000;
    const releaseSec = Math.min(ECHO_RELEASE_SEC, durationSec * 0.25);
    const decayEndSec = durationSec - releaseSec;
    // 正常 120 ms：1 ms 起音 → 8 ms 满幅保持 → 30 ms 降到 30% → (duration−release) 降到 1% → 8 ms 线性收尾。
    // 短切片（<30 ms 或 30–50 ms 启动片段）把前段等比压入 decayEnd 的 80%，保持严格单调且留出尾段。
    const preScale = Math.min(1, (decayEndSec * 0.8) / ECHO_FAST_END_SEC);
    const attackSec = ECHO_ATTACK_SEC * preScale;
    const holdEndSec = ECHO_HOLD_END_SEC * preScale;
    const fastEndSec = ECHO_FAST_END_SEC * preScale;
    this.stopEcho(now);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    const voiceGain = ctx.createGain();
    source.connect(voiceGain);
    voiceGain.connect(ctx.destination);
    this.connectRecording(voiceGain);
    const g = voiceGain.gain;
    const roundUs = (time: number): number => Math.round(time * 1e6) / 1e6;
    const atAttack = roundUs(now + attackSec);
    const atHold = roundUs(now + holdEndSec);
    const atFast = roundUs(now + fastEndSec);
    const atDecay = roundUs(now + decayEndSec);
    const atEnd = roundUs(now + durationSec);
    g.setValueAtTime(0, now);
    g.linearRampToValueAtTime(peakGain, atAttack);
    const holdAt = Math.max(atAttack, atHold);
    if (holdAt > atAttack) g.setValueAtTime(peakGain, holdAt);
    const fastAt = Math.max(holdAt, atFast);
    if (fastAt > holdAt) g.exponentialRampToValueAtTime(fastValue, fastAt);
    const decayAt = Math.max(fastAt, atDecay);
    if (decayAt > fastAt) g.exponentialRampToValueAtTime(floor, decayAt);
    g.linearRampToValueAtTime(0, atEnd);
    const offsetSec = chosen.offsetMs / 1000;
    source.onended = () => {
      if (this.echo?.source === source) this.echo = undefined;
      this.disconnectRecording(voiceGain);
    };
    try {
      source.start(now, offsetSec, durationSec);
    } catch {
      // 起声失败不影响音乐与输入路径。
      source.onended = null;
      return silent('start-failed');
    }
    this.echo = { source, gain: voiceGain };
    const meta: NonNullable<LogEvent['meta']> = {
      audio: 'echo',
      gain: peakGain,
      offsetMs: chosen.offsetMs,
      durationMs: chosen.durationMs,
      echoBase: gain,
      chosenType: chosen.type,
      candidateCount: occurrences.length,
      peak: roundSignificant(chosen.peak),
      rms: roundSignificant(chosen.rms),
      boost: roundTo(peakGain / gain, 2),
      playheadMs: roundTo(playheadMs, 1),
      playedStartMs: roundTo(playedStartMs, 1),
      chosenOccurrenceMs: roundTo(chosen.occurrenceMs, 1),
      chosenAgeMs: roundTo(playheadMs - chosen.occurrenceMs, 1),
      outputPeakEstimate: roundSignificant(chosen.peak * peakGain),
      analysisBpm: this.analysis.bpm,
      beatCount: this.beatsMs.length,
      beatCached: this.cachedBeatmap ? 1 : 0,
      syncDriftMs: roundTo(this.syncDriftRawMs, 1),
      syncRestarts: this.syncRestartsCount,
    };
    if (chosen.beatMs !== undefined) meta.beatMs = chosen.beatMs;
    return meta;
  }

  /**
   * 命中短时增强：在已有音乐增益节点上做短促包络（起音→保持→回到基准音量），
   * 受削波上限 0.98 约束且绝不压低已有增益。
   */
  playHitBoost(options: HitBoostOptions): NonNullable<LogEvent['meta']> {
    const ctx = this.context;
    const silent = (reason: string): NonNullable<LogEvent['meta']> => ({
      audio: 'silent', gain: 0, reason,
    });
    if (!ctx || !this.buffer || !this.gain) return silent('no-buffer');
    if (ctx.state !== 'running') return silent('suspended');
    if (!this.source) return silent('no-source');
    if (!(this.volume > 0)) return silent('muted');
    const { boostDb, boostFactor, durationMs } = options;
    if (!Number.isFinite(boostDb) || !Number.isFinite(boostFactor) || !(boostFactor > 1)) return silent('gain');
    if (!Number.isFinite(durationMs) || !(durationMs > 0)) return silent('gain');
    const base = this.volume;
    const capped = capMusicBoost(base, boostFactor);
    const now = ctx.currentTime;
    const totalSec = durationMs / 1000;
    const attackSec = Math.min(BOOST_ATTACK_SEC, totalSec * 0.2);
    const holdEndSec = Math.min(attackSec + BOOST_HOLD_SEC, totalSec * 0.6);
    const roundUs = (time: number): number => Math.round(time * 1e6) / 1e6;
    const atAttack = roundUs(now + attackSec);
    const atHold = roundUs(now + Math.max(attackSec, holdEndSec));
    const atEnd = roundUs(now + totalSec);
    const param = this.gain.gain;
    const held = this.boostState ? this.boostValueAt(now) : base;
    param.cancelScheduledValues(now);
    param.setValueAtTime(held, now);
    param.linearRampToValueAtTime(capped.target, atAttack);
    if (atHold > atAttack) param.setValueAtTime(capped.target, atHold);
    if (atEnd > atHold) param.exponentialRampToValueAtTime(base, atEnd);
    this.boostState = {
      base,
      target: capped.target,
      start: now,
      attackEnd: atAttack,
      holdEnd: atHold,
      end: atEnd,
    };
    return {
      audio: 'boost',
      gain: capped.target,
      boost: roundTo(capped.factor, 2),
      boostDb,
      durationMs,
      boostClipped: capped.clipped ? 1 : 0,
    };
  }

  sync(elapsedMs: number, playing: boolean) {
    const ctx = this.context;
    if (!ctx || !this.buffer || !this.gain) return;
    const offset = elapsedMs / 1000;
    const now = ctx.currentTime;
    if (this.source && playing && Math.abs(now - this.started - offset) < 0.065) {
      this.advancePlayed(elapsedMs);
      this.syncDriftRawMs = (now - this.started) * 1000 - elapsedMs;
      return;
    }
    this.stopEcho(now);
    this.source?.stop();
    this.source = undefined;
    this.syncDriftRawMs = 0;
    if (!playing || ctx.state !== 'running') return;
    this.advancePlayed(elapsedMs);
    const source = ctx.createBufferSource();
    source.buffer = this.buffer;
    source.loop = true;
    source.connect(this.gain);
    this.started = now - offset;
    source.start(0, offset % this.buffer.duration);
    this.source = source;
    this.syncRestartsCount++;
    this.syncDriftRawMs = (now - this.started) * 1000 - elapsedMs;
  }

  clear() {
    this.stopPreview();
    this.sync(0, false);
    this.boostState = undefined;
    this.roundActive = false;
    this.roundStartMs = 0;
    this.playedMaxMs = 0;
    this.syncDriftRawMs = 0;
    this.syncRestartsCount = 0;
    this.buffer = undefined;
    this.beatsMs = [];
    this.waveform = [];
    this.analysis = { bpm: 0, segments: [] };
    this.timebase = undefined;
    this.cachedBeatmap = false;
  }
}
