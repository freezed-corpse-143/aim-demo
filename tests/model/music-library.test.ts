import { describe, expect, it } from "vitest";
import { isBeatMap, isMusicTrack, parseMusicRef } from "../../src/model/music-library";
import type { BeatMap, MusicTrack } from "../../src/model/types";

const track: MusicTrack = {
  id: "ab".repeat(32), displayName: "练习.mp3", format: "mp3",
  sizeBytes: 1024, durationMs: 2000, importedAt: "2026-12-13T01:02:03.000Z",
};
const timebase = { origin: "pcm-start", sampleRate: 48000, frames: 96000 } as const;
const beat = { index: 0, timeMs: 0, strength: 1, confidence: 0.8 };
const segment = { startMs: 0, endMs: 1500, bpm: 120, anchorIndex: 0,
  beats: [beat, { ...beat, index: 2, timeMs: 1000 }] };
const map: BeatMap = { schemaVersion: 1, trackId: track.id, analyzerVersion: "v1", timebase, segments: [segment] };
const usable = (raw: unknown) => isBeatMap(raw, track.id, "v1", timebase);

describe("曲目引用", () => {
  it("未选、原 IndexedDB 键与库哈希不混用", () => {
    const id = "music_20261213-0000-4000-8000-000000000001";
    expect(parseMusicRef("")).toEqual({ source: "none" });
    expect(parseMusicRef(id)).toEqual({ source: "indexeddb", id });
    expect(parseMusicRef(`library:${track.id}`)).toEqual({ source: "library", id: track.id });
  });
  it.each([null, track.id, "music_../file", "https://example.org", `library:${track.id.toUpperCase()}`,
    `library:${track.id}/audio`, `library:${track.id.slice(1)}`])("拒绝未知引用 %s，不回退到本地路径", raw => {
    expect(parseMusicRef(raw)).toBeNull();
  });
});

describe("音乐元数据", () => {
  it("允许文件和时长的闭区间边界", () => {
    expect(isMusicTrack({ ...track, sizeBytes: 1, durationMs: 200 })).toBe(true);
    expect(isMusicTrack({ ...track, sizeBytes: 64 * 1024 ** 2, durationMs: 900000 })).toBe(true);
    for (const format of ["mp3", "wav", "ogg", "m4a"])
      expect(isMusicTrack({ ...track, format })).toBe(true);
  });
  it.each([{ sizeBytes: 0 }, { sizeBytes: 64 * 1024 ** 2 + 1 }, { durationMs: 199.99 },
    { durationMs: 900001 }, { format: "m3u" }, { format: "mp4" }, { id: `library:${track.id}` },
    { importedAt: "invalid" }, { importedAt: "2026-02-30T00:00:00.000Z" }, { displayName: " " }])("拒绝异常摘要 %j", fields => {
    expect(isMusicTrack({ ...track, ...fields })).toBe(false);
  });
});

describe("单遍拍谱缓存", () => {
  it("允许漏拍跳号、相邻分段与无拍的有效分析结果", () => {
    expect(usable({ ...map, segments: [segment, { ...segment, startMs: 1500, endMs: 2000,
      beats: [{ ...beat, timeMs: 1500 }] }] })).toBe(true);
    expect(usable({ ...map, segments: [] })).toBe(true);
  });
  it("无播放缓冲时也按单遍时长和时基校验", () => {
    expect(isBeatMap(map, track.id, "v1")).toBe(true);
    for (const invalid of [{ frames: 0 }, { frames: 43200001 }, { sampleRate: 0 }, { frames: 1.5 }]) {
      expect(isBeatMap({ ...map, timebase: { ...timebase, ...invalid } }, track.id, "v1")).toBe(false);
    }
  });
  it("换曲、换算法或播放时基改变必须重算", () => {
    expect(isBeatMap(map, "0".repeat(64), "v1", timebase)).toBe(false);
    expect(isBeatMap(map, track.id, "v2", timebase)).toBe(false);
    expect(isBeatMap(map, track.id, "v1", { ...timebase, frames: 96001 })).toBe(false);
    expect(isBeatMap(map, track.id, "v1", { ...timebase, sampleRate: 44100 })).toBe(false);
  });
  it.each([null, {}, { ...map, schemaVersion: 2 }, { ...map, timebase: null },
    { ...map, timebase: { ...timebase, origin: "file-start" } }, { ...map, segments: [null] },
    { ...map, segments: [segment, segment] }])("损坏或重叠的缓存按未命中处理 %j", raw => {
    expect(usable(raw)).toBe(false);
  });
  it.each([{ startMs: -1 }, { endMs: 2001 }, { bpm: 0 }, { anchorIndex: -1 }, { beats: [] },
    { beats: [null] }, { beats: [beat, { ...beat, timeMs: 500 }] },
    { beats: [beat, { ...beat, index: 1 }] }, { beats: [{ ...beat, timeMs: 1500 }] },
    { beats: [{ ...beat, confidence: 1.01 }] }, { beats: [{ ...beat, strength: NaN }] }])(
    "拒绝越界、重复和非法段 %j", fields => {
      expect(usable({ ...map, segments: [{ ...segment, ...fields }] })).toBe(false);
    });
});
