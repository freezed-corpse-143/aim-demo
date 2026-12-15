import type { BeatMap, MusicRef, MusicTimebase, MusicTrack } from "./types";

/** 分析算法版本；缓存只在版本与解码基准都一致时复用。 */
export const ANALYZER_VERSION = "stft-2";

const HASH = /^[0-9a-f]{64}$/;
const LEGACY_ID = /^music_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 分析结果与解码基准组装成缓存实体；版本由模型统一提供。 */
export function toBeatMap(trackId: string, timebase: MusicTimebase,
  analysis: { segments: BeatMap["segments"] }): BeatMap {
  return { schemaVersion: 1, trackId, analyzerVersion: ANALYZER_VERSION, timebase, segments: analysis.segments };
}

/** 非法引用不同于主动移除；不能把未知字符串用作文件名或请求地址。 */
export function parseMusicRef(raw: unknown): MusicRef | null {
  if (raw === "") return { source: "none" };
  if (typeof raw !== "string") return null;
  if (LEGACY_ID.test(raw)) return { source: "indexeddb", id: raw };
  if (!raw.startsWith("library:")) return null;
  const id = raw.slice("library:".length);
  return HASH.test(id) ? { source: "library", id } : null;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonnegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function within(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && value >= min && value <= max;
}

export function isMusicTrack(raw: unknown): raw is MusicTrack {
  if (!record(raw) || typeof raw.importedAt !== "string"
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(raw.importedAt)) return false;
  const date = new Date(raw.importedAt);
  return Number.isFinite(date.getTime()) && date.toISOString() === raw.importedAt
    && typeof raw.id === "string" && HASH.test(raw.id)
    && typeof raw.displayName === "string" && raw.displayName.length <= 512 && raw.displayName.trim() !== ""
    && (raw.format === "mp3" || raw.format === "wav" || raw.format === "ogg" || raw.format === "m4a")
    && nonnegativeInt(raw.sizeBytes) && raw.sizeBytes > 0 && raw.sizeBytes <= 64 * 1024 ** 2
    && within(raw.durationMs, 200, 900000);
}

/** 服务校验单遍谱；浏览器复用时还需传实际解码缓冲的时基。 */
export function isBeatMap(
  raw: unknown, trackId: string, analyzerVersion: string, playback?: MusicTimebase,
): raw is BeatMap {
  if (!record(raw) || raw.schemaVersion !== 1 || !HASH.test(trackId) || raw.trackId !== trackId
    || !analyzerVersion.trim() || raw.analyzerVersion !== analyzerVersion || !Array.isArray(raw.segments)) return false;
  const t = raw.timebase;
  if (!record(t) || t.origin !== "pcm-start" || !nonnegativeInt(t.sampleRate) || !t.sampleRate
    || !nonnegativeInt(t.frames)) return false;
  if (playback && (t.origin !== playback.origin || t.sampleRate !== playback.sampleRate || t.frames !== playback.frames)) return false;
  const durationMs = t.frames * 1000 / t.sampleRate;
  if (!within(durationMs, 200, 900000)) return false;

  let end = 0;
  for (const segment of raw.segments) {
    if (!record(segment) || !within(segment.startMs, end, durationMs)
      || !within(segment.endMs, segment.startMs, durationMs) || segment.endMs === segment.startMs
      || typeof segment.bpm !== "number" || !Number.isFinite(segment.bpm) || segment.bpm <= 0
      || !nonnegativeInt(segment.anchorIndex)
      || !Array.isArray(segment.beats) || segment.beats.length === 0) return false;
    end = segment.endMs;
    let index = -1;
    let time = -1;
    for (const beat of segment.beats) {
      if (!record(beat) || !nonnegativeInt(beat.index) || beat.index <= index
        || !within(beat.timeMs, segment.startMs, end) || beat.timeMs >= end || beat.timeMs <= time
        || !within(beat.strength, 0, 1) || !within(beat.confidence, 0, 1)) return false;
      index = beat.index;
      time = beat.timeMs;
    }
  }
  return true;
}
