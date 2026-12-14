import { parseMusicRef } from "../model/music-library";
import type { MusicTrack } from "../model/types";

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

/**
 * 恢复成功后拍谱写回的曲目 ID：只写本机库引用。
 * 非用户恢复（启动/配置刷新）的音频已从本曲库取得，必已发布；
 * 用户新选取的（含本地导入）须已在当前曲库列表，避免为未入库文件发写请求。
 */
export function cacheableTrackId(
  selectionId: string,
  userChoice: boolean,
  published: readonly Pick<MusicTrack, "id">[] | undefined,
): string | null {
  const ref = parseMusicRef(selectionId);
  if (ref?.source !== "library") return null;
  if (!userChoice) return ref.id;
  return published?.some(track => track.id === ref.id) ? ref.id : null;
}
