import type { DurationMode, MusicRepeat, MusicTrack } from "../model/types";

/** 多轮与无限训练都使用连续训练控制器；单轮走普通结算。 */
export function isContinuousRounds(rounds: number | null): boolean {
  return rounds === null || rounds > 1;
}

/** 总轮数：rounds 为正整数时封顶，null 表示无限（手动退出）。 */
export function totalRounds(rounds: number | null): number | null {
  if (rounds === null) return null;
  return Number.isFinite(rounds) ? Math.max(1, Math.floor(rounds)) : 1;
}

/** completedRounds 为本局完成后的已完成计数。 */
export function shouldContinue(rounds: number | null, completedRounds: number): boolean {
  const total = totalRounds(rounds);
  return total === null || completedRounds < total;
}

/** 本局时长(ms)：fixed 用 training.durationSec；track 用当前曲目完整解码时长(四舍五入整数 ms)。 */
export function roundDurationMs(durationMode: DurationMode, fixedMs: number, musicMs: number): number {
  if (durationMode === "fixed") {
    return Number.isFinite(fixedMs) ? Math.max(1, Math.round(fixedMs)) : 0;
  }
  if (!Number.isFinite(musicMs) || musicMs <= 0) return 0;
  return Math.max(1, Math.round(musicMs));
}

export function usesListRotation(repeat: MusicRepeat): boolean {
  return repeat === "list";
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

/** 列表起始索引:保存的当前曲目在库中则用它,否则第一首。 */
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
