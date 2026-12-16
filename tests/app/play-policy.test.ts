import { describe, expect, it } from "vitest";
import {
  isContinuousRounds,
  libraryTrackId,
  playlistRotation,
  playlistStartOrder,
  roundDurationMs,
  roundDurationSec,
  shouldContinue,
  startListIndex,
  totalRounds,
} from "../../src/app/play-policy";

describe("play-policy", () => {
  it("按 rounds 正交字段计算总轮数与是否继续(null=手动退出)", () => {
    expect(isContinuousRounds(1)).toBe(false);
    expect(isContinuousRounds(3)).toBe(true);
    expect(isContinuousRounds(null)).toBe(true);
    expect(totalRounds(1)).toBe(1);
    expect(totalRounds(3)).toBe(3);
    expect(totalRounds(0)).toBe(1);
    expect(totalRounds(Number.NaN)).toBe(1);
    expect(totalRounds(null)).toBeNull();
    expect(shouldContinue(1, 0)).toBe(true);
    expect(shouldContinue(1, 1)).toBe(false);
    expect(shouldContinue(3, 2)).toBe(true);
    expect(shouldContinue(3, 3)).toBe(false);
    expect(shouldContinue(50, 49)).toBe(true);
    expect(shouldContinue(null, 999)).toBe(true);
  });

  it("固定秒数与整曲时长独立,整曲向上取整整秒", () => {
    expect(roundDurationMs("fixed", 60_000, 123_456)).toBe(60_000);
    expect(roundDurationMs("fixed", Number.NaN, 123_456)).toBe(0);
    expect(roundDurationMs("track", 60_000, 1234.6)).toBe(1235);
    expect(roundDurationMs("track", 60_000, 199.4)).toBe(199);
    expect(roundDurationMs("track", 60_000, 900_000)).toBe(900_000);
    expect(roundDurationMs("track", 60_000, 0)).toBe(0);
    expect(roundDurationMs("track", 60_000, Number.NaN)).toBe(0);
    expect(roundDurationMs("track", 60_000, -1)).toBe(0);
    expect(roundDurationSec(200)).toBe(1);
    expect(roundDurationSec(1000)).toBe(1);
    expect(roundDurationSec(1001)).toBe(2);
    expect(roundDurationSec(900_000)).toBe(900);
    expect(roundDurationSec(0)).toBe(1);
  });

  it("解析曲库引用并计算起始索引与有界轮换顺序", () => {
    const tracks = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(libraryTrackId("library:b")).toBe("b");
    expect(libraryTrackId("music_legacy")).toBeNull();
    expect(libraryTrackId("library:")).toBeNull();
    expect(startListIndex(tracks, "library:b")).toBe(1);
    expect(startListIndex(tracks, "library:missing")).toBe(0);
    expect(startListIndex(tracks, "music_legacy")).toBe(0);
    expect(startListIndex([], "library:b")).toBe(0);

    expect(playlistRotation(0, 3)).toEqual([1, 2, 0]);
    expect(playlistRotation(2, 3)).toEqual([0, 1, 2]);
    expect(playlistRotation(-1, 3)).toEqual([0, 1, 2]);
    expect(playlistRotation(0, 1)).toEqual([0]);
    expect(playlistRotation(0, 0)).toEqual([]);
    expect(playlistRotation(7, 3)).toEqual([2, 0, 1]);

    expect(playlistStartOrder(1, 3)).toEqual([1, 2, 0]);
    expect(playlistStartOrder(0, 1)).toEqual([0]);
    expect(playlistStartOrder(0, 0)).toEqual([]);
    expect(playlistStartOrder(1, 3)).toHaveLength(3);
  });
});
