import { describe, expect, it } from "vitest";
import { migrateRound } from "../../src/store/migrations";

const rhythm = { trackId: "a".repeat(64), displayName: "鼓点.wav", analyzerVersion: "stft-1", targetsShown: 24, windowMs: 80 };

describe("migrateRound 节奏快照", () => {
  it("完整快照原样保留，删歌后历史不查曲库", () => {
    expect(migrateRound({ id: "x", rhythm }).rhythm).toEqual(rhythm);
  });

  it("旧局没有快照时保持缺失，不补默认值", () => {
    expect(migrateRound({ id: "x" }).rhythm).toBeUndefined();
    expect(migrateRound({ id: "x", rhythm: null }).rhythm).toBeUndefined();
  });

  it("字段不全或越界就整块丢弃，避免显示半截数据", () => {
    for (const broken of [
      { ...rhythm, trackId: "" }, { ...rhythm, displayName: "" }, { ...rhythm, analyzerVersion: "" },
      { ...rhythm, targetsShown: -1 }, { ...rhythm, windowMs: 0 },
      "鼓点.wav", [],
    ]) {
      expect(migrateRound({ id: "x", rhythm: broken }).rhythm).toBeUndefined();
    }
  });
});
