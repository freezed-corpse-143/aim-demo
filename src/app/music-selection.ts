import type { MusicStore, MusicTrack } from "../model/types";
import { parseMusicRef } from "../model/music-library";
import type { BeatMap } from "../model/types";

type Decode = (file: Blob, signal: AbortSignal,
  options: { trackId?: string; cached: BeatMap | null; onProgress?: (fraction: number) => void }) => Promise<void>;

/** 只持有一首曲目的源文件。提交配置前，已发布的库项仍可重选，不回滚删除。 */
export class MusicSelection {
  id = "";
  name = "";
  private file?: Blob;
  private operation = new AbortController();
  private readonly store: MusicStore;
  private readonly legacy: (id: string) => Promise<Blob | null>;
  private readonly decode: Decode;
  /** 供设置页显示分析进度；缓存命中时不会调用。 */
  onProgress?: (fraction: number) => void;

  constructor(store: MusicStore, legacy: (id: string) => Promise<Blob | null>, decode: Decode) {
    this.store = store;
    this.legacy = legacy;
    this.decode = decode;
  }

  get signal() { return this.operation.signal; }

  cancel() {
    this.operation.abort();
    this.operation = new AbortController();
  }

  clear() {
    this.cancel();
    this.id = this.name = "";
    this.file = undefined;
  }

  async restore(id: string, name: string) {
    this.cancel();
    const signal = this.signal;
    const ref = parseMusicRef(id);
    if (!ref) throw new Error("音乐引用无效，请重新选择");
    if (ref.source === "none") { this.clear(); return; }
    const file = ref.source === "library" ? await this.store.audio(ref.id, signal) : await this.legacy(ref.id);
    signal.throwIfAborted();
    if (!file) throw new Error("原曲已不存在，请重新选择");
    const trackId = ref.source === "library" ? ref.id : undefined;
    const cached = trackId ? await this.store.beatmap(trackId, signal).catch(() => null) : null;
    await this.decode(file, signal, { trackId, cached, onProgress: this.onProgress });
    signal.throwIfAborted();
    this.file = ref.source === "indexeddb" ? file : undefined;
    this.id = id;
    this.name = name;
  }

  choose(track: MusicTrack) {
    return this.restore(`library:${track.id}`, track.displayName);
  }

  async importFile(file: Blob, name: string) {
    this.cancel();
    const signal = this.signal;
    if (!file.size || file.size > 64 * 1024 ** 2) throw new Error("请选择非空且不超过 64 MiB 的音乐");
    if (!/\.(mp3|wav|ogg|m4a)$/i.test(name) && !/^audio\/(mpeg|mp3|wav|x-wav|ogg|mp4|x-m4a|m4a)$/.test(file.type))
      throw new Error("请选择 MP3、WAV、OGG 或 M4A 音乐");
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    signal.throwIfAborted();
    const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    await this.decode(file, signal, { cached: null, onProgress: this.onProgress });
    signal.throwIfAborted();
    this.id = `library:${hash}`;
    this.name = name;
    this.file = file;
  }

  async migrate() {
    if (parseMusicRef(this.id)?.source !== "indexeddb" || !this.file) throw new Error("请先重新读取旧曲目");
    await this.importFile(this.file, this.name);
  }

  /**
   * 切换失败后回到当前已加载的曲目：保留原 id/name，只用保留的 Blob 或已保存引用重新解码。
   * 不改变选择、不递归；是否重试由调用方决定一次。
   */
  async reloadCurrent() {
    // 没有本地 Blob 时与 restore 完全同路；未保存的本地曲目只需重新解码保留的文件。
    if (!this.file) {
      await this.restore(this.id, this.name);
      return;
    }
    this.cancel();
    const signal = this.signal;
    await this.decode(this.file, signal, { cached: null, onProgress: this.onProgress });
    signal.throwIfAborted();
  }

  async persist() {
    const ref = parseMusicRef(this.id);
    if (ref?.source !== "library") return;
    const signal = this.signal;
    const { tracks } = await this.store.list(signal);
    signal.throwIfAborted();
    let track: MusicTrack | undefined = tracks.find(t => t.id === ref.id);
    if (!track) {
      if (!this.file) throw new Error("原曲已不存在，请重新选择");
      track = await this.store.upload(this.file, this.name, signal);
      signal.throwIfAborted();
      if (track.id !== ref.id) throw new Error("入库曲目与所选文件不匹配，请重试");
    }
    this.file = undefined;
    this.name = track.displayName;
  }

  async deleteTrack(id: string, currentId: string) {
    if (`library:${id}` === currentId) throw new Error("请先更换或移除当前背景音乐并保存");
    await this.store.remove(id, this.signal);
  }
}
