import { expect, it } from "vitest";
import { canWriteBeatmap, cacheableTrackId } from "../../src/app/music-state";

const id = "a".repeat(64);
const ref = `library:${id}`;

it("切换后旧曲或迟到请求不得写拍谱缓存", () => {
  const base = { trackId: id, selectionId: ref, requestId: 2, currentRequestId: 2 };
  expect(canWriteBeatmap(base)).toBe(true);
  expect(canWriteBeatmap({ ...base, trackId: "b".repeat(64) })).toBe(false);
  expect(canWriteBeatmap({ ...base, trackId: null })).toBe(false);
  expect(canWriteBeatmap({ ...base, requestId: 1 })).toBe(false);
  expect(canWriteBeatmap({ ...base, selectionId: `library:${"b".repeat(64)}` })).toBe(false);
  expect(canWriteBeatmap({ ...base, selectionId: "music_20261213-0000-4000-8000-000000000001" })).toBe(false);
  expect(canWriteBeatmap({ ...base, selectionId: "" })).toBe(false);
});

it("启动恢复的库曲目已发布可写拍谱；用户新选取的仅在当前曲库列表才写", () => {
  const published = [{ id }];
  expect(cacheableTrackId(ref, false, undefined)).toBe(id);
  expect(cacheableTrackId(ref, true, undefined)).toBeNull();
  expect(cacheableTrackId(ref, true, [])).toBeNull();
  expect(cacheableTrackId(ref, true, published)).toBe(id);
  expect(cacheableTrackId(`library:${"b".repeat(64)}`, true, published)).toBeNull();
  expect(cacheableTrackId("music_20261213-0000-4000-8000-000000000001", false, published)).toBeNull();
  expect(cacheableTrackId("", false, published)).toBeNull();
});
