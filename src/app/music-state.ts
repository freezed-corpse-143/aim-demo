import { parseMusicRef } from "../model/music-library";

/** 只有当前实际加载的曲目、且请求仍是最新一次时，才允许写拍谱缓存。 */
export function canWriteBeatmap(input: {
  trackId: string | null;
  selectionId: string;
  requestId: number;
  currentRequestId: number;
}): boolean {
  const ref = parseMusicRef(input.selectionId);
  return input.trackId !== null
    && input.requestId === input.currentRequestId
    && ref?.source === "library"
    && ref.id === input.trackId;
}
