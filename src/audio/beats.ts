export { ANALYZER_VERSION } from "../model/music-library";

export interface Beat { index: number; timeMs: number; strength: number; confidence: number }
export interface BeatSegment {
  startMs: number;
  endMs: number;
  bpm: number;
  anchorIndex: number;
  beats: Beat[];
}
export interface Analysis { bpm: number; segments: BeatSegment[] }

export function beatsOf(analysis: Analysis) {
  return analysis.segments.flatMap(segment => segment.beats.map(beat => beat.timeMs));
}

const LOW = [30, 160];
const MID = [160, 1200];
const HIGH = [1200, 6000];
const WEIGHTS = [1, 0.8, 0.45];
/** 网格接受门槛与分段密度：证据不足时宁可只给「仅背景」。 */
const MIN_BEATS = 8;
const MIN_SLOT_RATE = 0.5;

function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array, bits: Uint8Array) {
  const n = re.length;
  for (let i = 0; i < n; i++) {
    const j = bits[i];
    if (j > i) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const step = n / len;
    for (let start = 0; start < n; start += len) {
      for (let k = 0; k < len / 2; k++) {
        const a = start + k;
        const b = a + len / 2;
        const wr = cos[k * step];
        const wi = -sin[k * step];
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/**
 * 流式起音检测：分块送入 PCM（不复制整曲），末帧统一估速、定相位、贴网格。
 * HT 只保留能量包络与每帧幅度，不保留全曲频谱。
 */
export class BeatAnalyzer {
  private readonly rate: number;
  private readonly size: number;
  private readonly hop: number;
  private readonly window: Float64Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly bits: Uint8Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly previous: Float64Array;
  private readonly ema = new Float64Array(3);
  private readonly bands: [number, number][];
  private readonly flux: number[][] = [[], [], []];
  private buffer: Float64Array;
  private filled = 0;

  constructor(rate: number) {
    this.rate = rate;
    this.size = rate >= 88000 ? 2048 : 1024;
    this.hop = this.size / 2;
    this.window = new Float64Array(this.size);
    for (let i = 0; i < this.size; i++) this.window[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / this.size);
    this.cos = new Float64Array(this.size / 2);
    this.sin = new Float64Array(this.size / 2);
    for (let i = 0; i < this.size / 2; i++) {
      this.cos[i] = Math.cos(2 * Math.PI * i / this.size);
      this.sin[i] = Math.sin(2 * Math.PI * i / this.size);
    }
    this.bits = new Uint8Array(this.size);
    const log = Math.log2(this.size);
    for (let i = 0; i < this.size; i++) {
      let value = 0;
      for (let b = 0; b < log; b++) value = (value << 1) | ((i >> b) & 1);
      this.bits[i] = value;
    }
    this.re = new Float64Array(this.size);
    this.im = new Float64Array(this.size);
    this.previous = new Float64Array(this.size / 2);
    this.buffer = new Float64Array(this.size);
    const bin = rate / this.size;
    this.bands = [LOW, MID, HIGH].map(([from, to]) =>
      [Math.max(1, Math.round(from / bin)), Math.min(this.size / 2 - 1, Math.round(to / bin))]);
  }

  push(chunk: Float32Array) {
    let at = 0;
    while (at < chunk.length) {
      const take = Math.min(this.size - this.filled, chunk.length - at);
      this.buffer.set(chunk.subarray(at, at + take), this.filled);
      this.filled += take;
      at += take;
      if (this.filled === this.size) {
        this.frame();
        this.buffer.copyWithin(0, this.hop);
        this.filled = this.size - this.hop;
      }
    }
  }

  private frame() {
    const { size } = this;
    for (let i = 0; i < size; i++) {
      this.re[i] = this.buffer[i] * this.window[i];
      this.im[i] = 0;
    }
    fft(this.re, this.im, this.cos, this.sin, this.bits);
    for (let band = 0; band < 3; band++) {
      const [from, to] = this.bands[band];
      let sum = 0;
      for (let bin = from; bin <= to; bin++) {
        const magnitude = Math.hypot(this.re[bin], this.im[bin]);
        const rise = magnitude - this.previous[bin];
        if (rise > 0) sum += rise;
        this.previous[bin] = magnitude;
      }
      const baseline = this.ema[band];
      this.ema[band] = baseline + 0.08 * (sum - baseline);
      // 比值压缩上限，避免单次重击主导整条包络。
      this.flux[band].push(baseline > 1e-9 ? Math.min(sum / baseline, 4) : 0);
    }
  }

  finish(frames: number): Analysis {
    const hopMs = this.hop * 1000 / this.rate;
    const envelope = new Float32Array(this.flux[0].length);
    for (let i = 0; i < envelope.length; i++) {
      envelope[i] = WEIGHTS[0] * this.flux[0][i] + WEIGHTS[1] * this.flux[1][i] + WEIGHTS[2] * this.flux[2][i];
    }
    const scale = percentile(envelope, 0.95);
    if (!(scale > 1e-3) || envelope.length < 64) return { bpm: 0, segments: [] };
    // 持续噪声的包络尖峰比接近 2；打击乐大部分帧安静、少数帧陡起。
    const median = percentile(envelope, 0.5);
    if (scale < median * 2.5) return { bpm: 0, segments: [] };
    const level = percentile(envelope, 0.2);
    for (let i = 0; i < envelope.length; i++) envelope[i] = Math.max(0, (envelope[i] - level) / (scale - level));

    const period = this.period(envelope, hopMs);
    if (!period) return { bpm: 0, segments: [] };
    const phase = this.phase(envelope, period);
    const beats: { frame: number; strength: number }[] = [];
    const threshold = 0.22;
    for (let slot = 0; ; slot++) {
      const center = phase + slot * period;
      if (center >= envelope.length) break;
      const reach = Math.max(1, Math.round(period * 0.16));
      let best = -1;
      let peak = 0;
      for (let offset = -reach; offset <= reach; offset++) {
        const index = Math.round(center) + offset;
        if (index < 0 || index >= envelope.length) continue;
        if (envelope[index] > peak) {
          peak = envelope[index];
          best = index;
        }
      }
      if (best >= 0 && peak >= threshold) beats.push({ frame: best, strength: peak });
    }
    const accepted = beats.length;
    if (accepted < MIN_BEATS || accepted < envelope.length / period * MIN_SLOT_RATE) return { bpm: 0, segments: [] };

    const bpm = 60 / (period * hopMs / 1000);
    const durationMs = frames * 1000 / this.rate;
    const half = this.size / 2;
    const segments: BeatSegment[] = [];
    let current: BeatSegment | undefined;
    let lastFrame = -Infinity;
    for (const beat of beats) {
      const timeMs = Math.min(durationMs, Math.max(0, (beat.frame * this.hop + half) * 1000 / this.rate));
      if (!current || beat.frame - lastFrame > period * 2.5) {
        if (current) segments.push(current);
        const index = segments.reduce((sum, segment) => sum + segment.beats.length, 0);
        current = { startMs: Math.round(timeMs), endMs: Round(durationMs), bpm: Round(bpm),
          anchorIndex: index, beats: [] };
      }
      lastFrame = beat.frame;
      current.beats.push({ index: current.anchorIndex + current.beats.length, timeMs: Math.round(timeMs),
        strength: Round(Math.min(1, beat.strength)), confidence: Round(Math.min(1, beat.strength)) });
    }
    if (current) segments.push(current);
    const solid = segments.filter(segment => segment.beats.length >= 4);
    if (!solid.length || accepted < MIN_BEATS) return { bpm: 0, segments: [] };
    // 段尾对齐下一段起点，最后一段到曲末；空档留给排程停靶。
    solid.forEach((segment, i) => {
      const next = solid[i + 1];
      segment.endMs = next ? segment.startMs + Math.round(segment.beats.length * period * hopMs)
        : Math.round(durationMs);
      if (segment.endMs <= segment.startMs) segment.endMs = segment.startMs + Math.round(period * hopMs);
    });
    return { bpm: Round(bpm), segments: solid };
  }

  /** 自相关挑周期；整段无周期（噪声、无鼓）返回 0，不用虚拟拍凑数。 */
  private period(envelope: Float32Array, hopMs: number) {
    const score = (frames: number) => {
      const lag = Math.round(frames);
      if (lag < 2 || lag >= envelope.length) return 0;
      let sum = 0;
      for (let i = 0; i + lag < envelope.length; i++) sum += envelope[i] * envelope[i + lag];
      return sum / (envelope.length - lag);
    };
    let energy = 0;
    for (const value of envelope) energy += value * value;
    energy /= envelope.length;
    if (!(energy > 1e-6)) return 0;
    let best = 0;
    let bestScore = 0;
    for (let bpm = 60; bpm <= 200; bpm += 0.5) {
      const value = score(60000 / bpm / hopMs);
      if (value > bestScore) {
        bestScore = value;
        best = 60000 / bpm / hopMs;
      }
    }
    // 无周期性的噪声在任意滞后上都不自相似。
    if (!best || bestScore / energy < 0.3) return 0;
    // 自相关只有 0.5 拍间隔、0.5 BPM 的分辨率；长曲上这点误差会累积成漂移，
    // 半数拍落在搜索窗口外。按「槽内峰值均值」在细网格上重新拟合周期。
    let refined = best;
    let bestFit = this.fit(envelope, best).score;
    for (let delta = -2; delta <= 2; delta += 0.05) {
      const candidate = best + delta;
      if (candidate <= 2) continue;
      const fit = this.fit(envelope, candidate).score;
      if (fit > bestFit) {
        bestFit = fit;
        refined = candidate;
      }
    }
    // 半速网格若每个槽都真有起音，说明实际是更密的拍。
    const minimum = 60000 / 200 / hopMs;
    while (refined / 2 >= minimum && this.occupancy(envelope, refined / 2) >= 0.9) refined /= 2;
    return refined;
  }

  private occupancy(envelope: Float32Array, period: number) {
    const reach = Math.max(1, Math.round(period * 0.16));
    let slots = 0;
    let hit = 0;
    for (let center = 0; center < envelope.length; center += period) {
      slots++;
      const index = Math.round(center);
      for (let offset = -reach; offset <= reach; offset++) {
        const at = index + offset;
        if (at >= 0 && at < envelope.length && envelope[at] >= 0.22) {
          hit++;
          break;
        }
      }
    }
    return slots ? hit / slots : 0;
  }

  private phase(envelope: Float32Array, period: number) {
    return this.fit(envelope, period).phase;
  }

  /** 对给定周期，取槽内峰值均值最高的相位；用作周期细拟合的目标函数。 */
  private fit(envelope: Float32Array, period: number) {
    const slots = Math.round(period);
    let bestPhase = 0;
    let bestScore = -1;
    for (let phase = 0; phase < Math.max(1, slots); phase++) {
      let sum = 0;
      let count = 0;
      for (let frame = phase; frame < envelope.length; frame += period) {
        const index = Math.round(frame);
        const reach = Math.max(1, Math.round(period * 0.16));
        let peak = 0;
        for (let offset = -reach; offset <= reach; offset++) {
          const at = index + offset;
          if (at >= 0 && at < envelope.length && envelope[at] > peak) peak = envelope[at];
        }
        sum += peak;
        count++;
      }
      const value = count ? sum / count : 0;
      if (value > bestScore) {
        bestScore = value;
        bestPhase = phase;
      }
    }
    return { phase: bestPhase, score: bestScore };
  }
}

function Round(value: number) {
  return Math.round(value * 1000) / 1000;
}

function percentile(values: Float32Array, q: number) {
  if (!values.length) return 0;
  const sorted = Float32Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)))];
}

export function analyzeMusic(samples: Float32Array, rate: number): Analysis {
  const analyzer = new BeatAnalyzer(rate);
  analyzer.push(samples);
  return analyzer.finish(samples.length);
}
