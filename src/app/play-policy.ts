import type { MusicTrack, PlayPolicy } from "../model/types";

/** 固定单局;其余策略在当前局结束后连续自动进入下一局。 */
export function isContinuousPolicy(policy: PlayPolicy): boolean {
  return policy !== "fixed";
}

/** 总轮数:fixed=1;rounds=设置值(至少 1);endless 返回 null 表示无限。 */
export function totalRounds(policy: PlayPolicy, playRounds: number): number | null {
  if (policy === "fixed") return 1;
  if (policy === "rounds") {
    return Number.isFinite(playRounds) ? Math.max(1, Math.floor(playRounds)) : 1;
  }
  return null;
}

/** completedRounds 为本局完成后的已完成计数。 */
export function shouldContinue(policy: PlayPolicy, completedRounds: number, playRounds: number): boolean {
  const total = totalRounds(policy, playRounds);
  return total === null || completedRounds < total;
}

/** 本局时长(ms):fixed 用训练时长;其余策略用当前曲目完整解码时长(四舍五入到整数 ms,无效返回 0)。 */
export function roundDurationMs(policy: PlayPolicy, fixedMs: number, musicMs: number): number {
  if (policy === "fixed") {
    return Number.isFinite(fixedMs) ? Math.max(1, Math.round(fixedMs)) : 0;
  }
  if (!Number.isFinite(musicMs) || musicMs <= 0) return 0;
  return Math.max(1, Math.round(musicMs));
}

/** Round 快照的整数秒时长:向上取整,至少 1 秒(允许 0.2 s 短曲与最多 900 s 长曲)。 */
export function roundDurationSec(durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 1;
  return Math.max(1, Math.ceil(durationMs / 1000));
}

/** 从已保存音乐引用解析本机库曲目 id;非 library 引用返回 null。 */
export function libraryTrackId(musicId: string): string | null {
  const prefix = "library:";
  return musicId.startsWith(prefix) && musicId.length > prefix.length ? musicId.slice(prefix.length) : null;
}

/** 无尽列表起始索引:保存的当前曲目在库中则用它,否则第一首。 */
export function startListIndex(tracks: readonly Pick<MusicTrack, "id">[], musicId: string): number {
  const id = libraryTrackId(musicId);
  if (!id) return 0;
  const index = tracks.findIndex(track => track.id === id);
  return index >= 0 ? index : 0;
}

/** 从 currentIndex 的下一首开始循环整张列表(最多 length 次尝试,包含回到自身)。 */
export function playlistRotation(currentIndex: number, length: number): number[] {
  if (!Number.isInteger(length) || length <= 0) return [];
  const start = Number.isFinite(currentIndex)
    ? ((Math.floor(currentIndex) % length) + length) % length
    : 0;
  const order: number[] = [];
  for (let step = 1; step <= length; step++) order.push((start + step) % length);
  return order;
}

/** 起始尝试顺序:优先 startIndex,随后按轮换顺序;总次数有界为 length。 */
export function playlistStartOrder(startIndex: number, length: number): number[] {
  if (!Number.isInteger(length) || length <= 0) return [];
  const start = Number.isFinite(startIndex)
    ? ((Math.floor(startIndex) % length) + length) % length
    : 0;
  return [start, ...playlistRotation(start, length).filter(index => index !== start)];
}
