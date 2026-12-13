import type { HitSoundPack, SoundAsset } from "../model/types";

/** 导入上限：3 MB（与 docs/architecture/runtime-model.md §6 一致）。 */
export const MAX_HIT_SOUND_BYTES = 3 * 1024 * 1024;
/** 归一化目标峰值。 */
const TARGET_PEAK_DB = -1;
/** 极端静音素材的增益上限，避免把噪声底放大成爆音。 */
const MAX_GAIN_DB = 24;

export type AudioFormat = "wav" | "mp3" | "ogg";

export interface AudioFileLike {
  name: string;
  size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** decodeAudioData 的最小结果形状，便于 node 测试注入。 */
export interface DecodedLike {
  duration: number;
  sampleRate: number;
  numberOfChannels: number;
  getChannelData(channel: number): Float32Array;
}

export interface ImportDeps {
  /** SHA-256，十六进制（浏览器用 crypto.subtle）。 */
  digest(bytes: ArrayBuffer): Promise<string>;
  /** 解码验证；实现可以复制字节，避免分离调用方的 ArrayBuffer。 */
  decode(bytes: ArrayBuffer): Promise<DecodedLike>;
}

export interface ImportedHitSound {
  asset: SoundAsset;
  pack: HitSoundPack;
  bytes: ArrayBuffer;
  decoded: DecodedLike;
}

export type SoundImportErrorCode = "too-large" | "unsupported" | "decode";

export class SoundImportError extends Error {
  readonly code: SoundImportErrorCode;

  constructor(code: SoundImportErrorCode, message: string) {
    super(message);
    this.name = "SoundImportError";
    this.code = code;
  }
}

const MIME: Record<AudioFormat, SoundAsset["mime"]> = {
  wav: "audio/wav",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
};

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) out += String.fromCharCode(bytes[offset + i] ?? 0);
  return out;
}

/** 按文件头嗅探格式，不信扩展名。 */
export function sniffAudioFormat(bytes: ArrayBuffer): AudioFormat | null {
  if (bytes.byteLength < 12) return null;
  const view = new Uint8Array(bytes);
  if (ascii(view, 0, 4) === "RIFF" && ascii(view, 8, 4) === "WAVE") return "wav";
  if (ascii(view, 0, 4) === "OggS") return "ogg";
  if (ascii(view, 0, 3) === "ID3") return "mp3";
  // MPEG 音频帧同步：11 个 1。
  if (view[0] === 0xff && ((view[1] ?? 0) & 0xe0) === 0xe0) return "mp3";
  return null;
}

/** 把峰值归一化到 -1 dBFS 所需的增益（dB）。 */
export function normalizationGainDb(channels: ReadonlyArray<Float32Array>): number {
  let peak = 0;
  for (const channel of channels) {
    for (let i = 0; i < channel.length; i++) {
      const value = Math.abs(channel[i] ?? 0);
      if (value > peak) peak = value;
    }
  }
  if (peak <= 0) return 0;
  const gain = TARGET_PEAK_DB - 20 * Math.log10(peak);
  return Math.round(Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, gain)) * 100) / 100;
}

/** 浏览器与 Node 20+ 都有的 SHA-256。 */
export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 校验五段用户文件，按文件名 Kill 1–5 排序；全部解码成功才生成音效包。 */
export async function importKillSequence(
  files: readonly AudioFileLike[],
  deps: ImportDeps,
): Promise<{ pack: HitSoundPack; imports: ImportedHitSound[] }> {
  if (files.length !== 5) throw new SoundImportError("unsupported", "必须选择 Kill 1–5 共 5 个文件");
  const ordered: AudioFileLike[] = [];
  for (const file of files) {
    const match = /\bkill[\s_-]*([1-5])(?=\D|$)/i.exec(file.name);
    if (!match) throw new SoundImportError("unsupported", `文件名须包含 Kill 1–5：${file.name}`);
    const index = Number(match[1]) - 1;
    if (ordered[index]) throw new SoundImportError("unsupported", `Kill ${index + 1} 编号重复`);
    ordered[index] = file;
  }
  const imports = await Promise.all(ordered.map((file) => importHitSound(file, deps)));
  const ids = imports.map((item) => item.asset.sha256).join(":");
  const bytes = new TextEncoder().encode(ids);
  const digest = await deps.digest(bytes.buffer as ArrayBuffer);
  const sequence = imports.map((item) => ({
    assetId: item.asset.id,
    gainDb: item.asset.gainDb,
  }));
  return {
    pack: {
      schemaVersion: 1,
      id: `hs_seq_${digest.slice(0, 12)}`,
      name: "自定义 Kill 1–5",
      hit: { ...imports[0]!.pack.hit },
      sequence,
      polyphony: 8,
      retriggerMs: 30,
    },
    imports,
  };
}

export async function importHitSound(
  file: AudioFileLike,
  deps: ImportDeps,
): Promise<ImportedHitSound> {
  if (file.size > MAX_HIT_SOUND_BYTES) {
    throw new SoundImportError("too-large", "音效文件超过 3 MB");
  }
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > MAX_HIT_SOUND_BYTES) {
    throw new SoundImportError("too-large", "音效文件超过 3 MB");
  }
  const format = sniffAudioFormat(bytes);
  if (format === null) {
    throw new SoundImportError("unsupported", "仅支持 wav / mp3 / ogg");
  }

  const sha256 = await deps.digest(bytes);
  const byteLength = bytes.byteLength;
  let decoded: DecodedLike;
  try {
    decoded = await deps.decode(bytes);
  } catch {
    throw new SoundImportError("decode", "音频解码失败，文件可能已损坏");
  }
  if (decoded.numberOfChannels <= 0 || decoded.duration <= 0) {
    throw new SoundImportError("decode", "音频没有可播放的内容");
  }

  const channels = Array.from({ length: decoded.numberOfChannels }, (_, index) =>
    decoded.getChannelData(index),
  );
  const gainDb = normalizationGainDb(channels);
  const short = sha256.slice(0, 12);

  const asset: SoundAsset = {
    id: `sa_${short}`,
    sha256,
    mime: MIME[format],
    durationMs: Math.round(decoded.duration * 1000),
    sampleRate: decoded.sampleRate,
    channels: decoded.numberOfChannels,
    bytes: byteLength,
    gainDb,
  };
  const pack: HitSoundPack = {
    schemaVersion: 1,
    id: `hs_${short}`,
    name: file.name,
    hit: { assetId: asset.id, gainDb, pitchJitterSemitones: 0 },
    polyphony: 8,
    retriggerMs: 30,
  };
  return { asset, pack, bytes, decoded };
}
