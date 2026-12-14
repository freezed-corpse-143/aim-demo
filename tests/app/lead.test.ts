import { expect, it } from "vitest";
import { autoLeadMs, averageReactionMs, validReactionMs } from "../../src/app/lead";

it("剔除 NaN、非有限与超出人类区间的反应时间", () => {
  expect(validReactionMs(Number.NaN)).toBeNull();
  expect(validReactionMs(Number.POSITIVE_INFINITY)).toBeNull();
  expect(validReactionMs(79)).toBeNull();
  expect(validReactionMs(3001)).toBeNull();
  expect(validReactionMs(80)).toBe(80);
  expect(validReactionMs(3000)).toBe(3000);
});

it("均值只用有效样本，并只取前 100 个", () => {
  expect(averageReactionMs([Number.NaN, 50, 200, 4000, 300])).toBe(250);
  expect(averageReactionMs([100, 200, 300], 2)).toBe(150);
  expect(averageReactionMs([Number.NaN, 10, 20])).toBeNull();
});

it("自动提前量钳制到 80–1000ms，无样本回落 280ms", () => {
  expect(autoLeadMs(null)).toBe(280);
  expect(autoLeadMs(5)).toBe(80);
  expect(autoLeadMs(5000)).toBe(1000);
  expect(autoLeadMs(Number.NaN)).toBe(280);
  expect(autoLeadMs(437.6)).toBe(438);
});
