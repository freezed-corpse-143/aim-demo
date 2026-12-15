import { expect, it } from "vitest";
import { createMusicStore } from "../../src/store/music-library";
import { ANALYZER_VERSION } from "../../src/model/music-library";
import type { BeatMap } from "../../src/model/types";

const signal = new AbortController().signal;
const track = { id: "a".repeat(64), displayName: "鼓点.wav", sizeBytes: 32100, durationMs: 1000,
  format: "wav", importedAt: "2026-12-13T00:00:00.000Z" };

it("写操作从同源获取令牌，中文曲名不变成路径，上传原始字节", async () => {
  const requests: string[] = [];
  const api = createMusicStore(async (url, init) => {
    requests.push(String(url));
    if (String(url).endsWith("/session")) return Response.json({ token: "one" });
    const headers = new Headers(init?.headers);
    expect(headers.get("x-music-token")).toBe("one");
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    expect(decodeURIComponent(headers.get("x-music-name")!)).toBe(track.displayName);
    expect(await new Response(init?.body).text()).toBe("audio");
    return Response.json(track, { status: 201 });
  });
  expect(await api.upload(new Blob(["audio"]), track.displayName, signal)).toEqual(track);
  await api.remove(track.id, signal);
  expect(requests).toContain(`/api/music/tracks/${track.id}`);
  await expect(api.audio("../outside", signal)).rejects.toThrow();
  expect(requests.every(url => url.startsWith("/api/music/") && !url.includes(".."))).toBe(true);
});

it("区分空库、离线、损坏摘要和缺曲", async () => {
  const library = { location: "本机", tracks: [] };
  const store = (value: unknown) => createMusicStore(async () => Response.json(value));
  expect(await store(library).list(signal)).toEqual(library);
  await expect(store({ ...library, tracks: [{ ...track, id: "outside" }] }).list(signal)).rejects.toThrow();
  await expect(createMusicStore(async () => new Response("<html>" )).list(signal)).rejects.toThrow(/连接/);
  await expect(createMusicStore(async () => Response.json({code:"not_found"}, {status:404}))
    .audio(track.id, signal)).rejects.toThrow(/不存在/);
});

it("拍谱缓存只在算法版本一致时采用，404 视为未分析", async () => {
  const map: BeatMap = { schemaVersion: 1, trackId: track.id, analyzerVersion: ANALYZER_VERSION,
    timebase: { origin: "pcm-start", sampleRate: 48000, frames: 48000 },
    segments: [{ startMs: 0, endMs: 1000, bpm: 120, anchorIndex: 0,
      beats: [{ index: 0, timeMs: 10, strength: 1, confidence: 1 }] }] };
  const api = (body: unknown, status = 200) => createMusicStore(async (url, init) => {
    if (String(url).endsWith("/session")) return Response.json({ token: "one" });
    if (init?.method === "PUT") {
      expect(new Headers(init.headers).get("x-music-token")).toBe("one");
      expect(JSON.parse(String(init.body))).toEqual(map);
      return new Response(null, { status: 204 });
    }
    return Response.json(body, { status });
  });
  expect(await api(map).beatmap(track.id, signal)).toEqual(map);
  // 升级到 stft-2 后，旧版拍谱必须视为未命中，触发重算。
  expect(await api({ ...map, analyzerVersion: "stft-1" }).beatmap(track.id, signal)).toBeNull();
  expect(await api({ code: "not_found" }, 404).beatmap(track.id, signal)).toBeNull();
  await api(map).saveBeatmap(track.id, map, signal);
});

it("接受 M4A 曲目并把服务端不支持提示写全", async () => {
  const m4a = { ...track, displayName: "Growl.m4a", format: "m4a" };
  const api = createMusicStore(async (url, init) => {
    if (String(url).endsWith("/session")) return Response.json({ token: "one" });
    if (init?.method === "POST") return Response.json({ code: "unsupported" }, { status: 422 });
    return Response.json({ location: "本机", tracks: [{ ...m4a, analysis: null }] });
  });
  expect((await api.list(signal)).tracks[0]!.format).toBe("m4a");
  await expect(api.upload(new Blob(["bad"]), "bad.txt", signal))
    .rejects.toThrow("仅支持 MP3、WAV、OGG 或 M4A 音乐");
});
