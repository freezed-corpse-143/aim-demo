import { describe, expect, it } from "vitest";
import {
  isContinuousPolicy,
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
  it("计算各策略总轮数并判断是否继续", () => {
    expect(isContinuousPolicy("fixed")).toBe(false);
    expect(isContinuousPolicy("rounds")).toBe(true);
    expect(isContinuousPolicy("endless-single")).toBe(true);
    expect(isContinuousPolicy("endless-list")).toBe(true);
    expect(totalRounds("fixed", 3)).toBe(1);
    expect(totalRounds("rounds", 3)).toBe(3);
    expect(totalRounds("rounds", 0)).toBe(1);
    expect(totalRounds("rounds", Number.NaN)).toBe(1);
    expect(totalRounds("endless-single", 3)).toBeNull();
    expect(totalRounds("endless-list", 3)).toBeNull();
    expect(shouldContinue("fixed", 0, 3)).toBe(true);
    expect(shouldContinue("fixed", 1, 3)).toBe(false);
    expect(shouldContinue("rounds", 0, 1)).toBe(true);
    expect(shouldContinue("rounds", 1, 1)).toBe(false);
    expect(shouldContinue("rounds", 2, 3)).toBe(true);
    expect(shouldContinue("rounds", 3, 3)).toBe(false);
    expect(shouldContinue("rounds", 49, 50)).toBe(true);
    expect(shouldContinue("endless-single", 999, 1)).toBe(true);
    expect(shouldContinue("endless-list", 999, 1)).toBe(true);
  });

  it("固定策略用训练时长，音乐驱动策略用整曲时长并向上取整整秒", () => {
    expect(roundDurationMs("fixed", 60_000, 123_456)).toBe(60_000);
    expect(roundDurationMs("fixed", Number.NaN, 123_456)).toBe(0);
    expect(roundDurationMs("rounds", 60_000, 1234.6)).toBe(1235);
    expect(roundDurationMs("endless-single", 60_000, 199.4)).toBe(199);
    expect(roundDurationMs("endless-list", 60_000, 900_000)).toBe(900_000);
    expect(roundDurationMs("rounds", 60_000, 0)).toBe(0);
    expect(roundDurationMs("rounds", 60_000, Number.NaN)).toBe(0);
    expect(roundDurationMs("rounds", 60_000, -1)).toBe(0);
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
