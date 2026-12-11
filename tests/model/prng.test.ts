import { describe, expect, it } from "vitest";
import { mulberry32 } from "../../src/model/prng";

describe("mulberry32", () => {
  it("同一 seed 产生同一序列", () => {
    const a = mulberry32(20731);
    const b = mulberry32(20731);
    const seqA = Array.from({ length: 8 }, () => a());
    const seqB = Array.from({ length: 8 }, () => b());
    expect(seqA).toEqual(seqB);
  });

  it("输出落在 [0, 1)", () => {
    const rng = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
      const v = rng();
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThan(1);
    }
  });

  it("不同 seed 产生不同序列", () => {
    const a = mulberry32(1);
    const b = mulberry32(2);
    const seqA = Array.from({ length: 5 }, () => a());
    const seqB = Array.from({ length: 5 }, () => b());
    expect(seqA).not.toEqual(seqB);
  });

  it("seed 按 uint32 归一：1 与 1 + 2^32 等价", () => {
    const a = mulberry32(1);
    const b = mulberry32(1 + 0x1_0000_0000);
    expect(a()).toBe(b());
  });
});
