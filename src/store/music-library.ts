import type { BeatMap, MusicLibrary, MusicStore } from "../model/types";
import { ANALYZER_VERSION, isBeatMap, isMusicTrack, parseMusicRef } from "../model/music-library";

const offline = "无法连接本机音乐库，请检查应用服务后重试";
const messages: Record<string, string> = {
  unavailable: "音乐库或验音工具不可用，请检查服务配置", busy: "音乐库正忙，请稍后重试",
  no_space: "磁盘空间不足，请释放空间后重试", forbidden: "音乐库访问被拒绝，请检查权限",
  invalid: "音乐文件或参数无效", unsupported: "仅支持 MP3、WAV、OGG 或 M4A 音乐",
  decode: "音乐解码失败，请检查文件", duration: "音乐时长须为 0.2 秒至 15 分钟",
  too_large: "单曲不能超过 64 MiB", not_found: "原曲已不存在，请重新选择", io: "读写本机音乐库失败",
};

function trackPath(id: string) {
  if (!parseMusicRef(`library:${id}`)) throw new Error("曲目编号无效");
  return `/tracks/${id}`;
}

export function createMusicStore(request: typeof fetch): MusicStore {
  async function send(path: string, signal: AbortSignal, init?: RequestInit) {
    let response: Response;
    try {
      response = await request(`/api/music${path}`, { cache: "no-store", redirect: "error", ...init, signal });
    } catch {
      signal.throwIfAborted();
      throw new Error(offline);
    }
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(Object.hasOwn(messages, error?.code) ? messages[error.code] : offline);
    }
    return response;
  }

  async function json(path: string, signal: AbortSignal, init?: RequestInit) {
    const response = await send(path, signal, init);
    if (!response.headers.get("content-type")?.includes("application/json")) throw new Error(offline);
    return response.json();
  }

  async function token(signal: AbortSignal) {
    const result = await json("/session", signal);
    if (typeof result?.token !== "string" || !result.token) throw new Error(offline);
    return result.token;
  }

  return {
    async list(signal) {
      const data: MusicLibrary = await json("/tracks", signal);
      if (typeof data?.location !== "string" || !Array.isArray(data.tracks) || !data.tracks.every(t =>
        isMusicTrack(t) && (t.analysis === null || (typeof t.analysis?.analyzerVersion === "string"
          && (t.analysis.status === "background" || t.analysis.status === "rhythm"))))) {
        throw new Error("曲库列表损坏，请刷新重试");
      }
      return data;
    },
    async audio(id, signal) {
      const response = await send(`${trackPath(id)}/audio`, signal);
      if (response.headers.get("content-type")?.includes("text/html")) throw new Error(offline);
      return response.blob();
    },
    async upload(file, name, signal) {
      const track = await json("/tracks", signal, { method: "POST", body: file,
        headers: { "x-music-token": await token(signal), "x-music-name": encodeURIComponent(name) } });
      if (!isMusicTrack(track)) throw new Error("入库响应无效，请刷新曲库");
      return track;
    },
    async remove(id, signal) {
      await send(trackPath(id), signal, { method: "DELETE", headers: { "x-music-token": await token(signal) } });
    },
    async beatmap(id, signal) {
      let response: Response;
      try {
        response = await request(`/api/music${trackPath(id)}/beatmap`, { cache: "no-store", redirect: "error", signal });
      } catch {
        signal.throwIfAborted();
        throw new Error(offline);
      }
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(offline);
      const map = await response.json().catch(() => null);
      return isBeatMap(map, id, ANALYZER_VERSION) ? map : null;
    },
    async saveBeatmap(id, map, signal) {
      await send(`${trackPath(id)}/beatmap`, signal, { method: "PUT", body: JSON.stringify(map),
        headers: { "x-music-token": await token(signal), "content-type": "application/json" } });
    },
  };
}
