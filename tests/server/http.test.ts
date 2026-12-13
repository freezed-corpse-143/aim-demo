import { fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { ANALYZER_VERSION } from "../../src/model/music-library";

function start(script: string, ...args: string[]) {
  const child = fork(`server/${script}.ts`, ["--test-library", ...args], {
    silent: true, execArgv: [], env: { ...process.env, AIM_MUSIC_DIR: "invalid-relative-directory" },
  });
  const closed = once(child, "exit");
  let errors = "";
  child.stderr!.on("data", chunk => { errors += chunk; });
  return {
    child, closed, errors: () => errors,
    async stop() {
      if (child.connected) child.disconnect();
      expect((await closed)[0], errors).toBe(0);
    },
  };
}

async function launch(...args: string[]) {
  const app = start("launch", "--port", "0", ...args);
  for await (const line of createInterface({ input: app.child.stdout! })) {
    const match = /^http:\/\/localhost:(\d+)\/$/.exec(line);
    if (match) return { ...app, port: Number(match[1]), origin: `http://127.0.0.1:${match[1]}` };
  }
  throw new Error(app.errors() || "启动器未报告页面端口");
}

// 直接发送原始路径与 Host，避免 fetch 在发出请求前做规范化。
function get(port: number, path: string, headers: Record<string, string> = {}) {
  const { promise, resolve, reject } = Promise.withResolvers<number | undefined>();
  request({ host: "127.0.0.1", port, path, headers }, response => {
    response.resume();
    resolve(response.statusCode);
  }).on("error", reject).end();
  return promise;
}

it("开发页拒绝伪造 Host、外部来源和跨站读取令牌；写入同时需要精确来源与令牌", async () => {
  const app = await launch();
  try {
    const { port, origin } = app;
    const session = "/api/music/session";
    expect(await get(port, "/", { Host: `localhost:${port}` })).toBe(200);
    expect(await get(port, "/", { Host: `untrusted.test:${port}` })).toBe(403);
    for (const file of ["/server/launch.ts", "/SERVER/launch.ts?raw", "/server/.tmp-media/tools.json"]) {
      expect([403, 404]).toContain(await get(port, file));
    }
    expect(await get(port, session, { Origin: "https://untrusted.test", "X-Forwarded-Host": `localhost:${port}` })).toBe(403);
    expect(await get(port, session, { "Sec-Fetch-Site": "same-site" })).toBe(403);
    const response = await fetch(origin + session);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.has("access-control-allow-origin")).toBe(false);
    const { token } = await response.json();
    expect(token).toBeTruthy();
    const tracks = `${origin}/api/music/tracks`;
    const forbidden: Record<string, string>[] = [
      { origin }, { "x-music-token": token }, { origin: `http://localhost:${port}`, "x-music-token": token },
    ];
    for (const headers of forbidden) {
      const denied = await fetch(tracks, { method: "POST", headers });
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({ code: "forbidden" });
    }
    const badName = await fetch(tracks, { method: "POST", headers: { origin, "x-music-token": token, "x-music-name": "%ff" } });
    expect(badName.status).toBe(400);
    expect(await badName.json()).toEqual({ code: "invalid" });
  } finally {
    await app.stop();
  }
});

it("临时库与页面独立启停，释放端口、清理目录，非法路径不能读文件或回退页面", async () => {
  const app = await launch("--production");
  let location: string;
  try {
    const { port, origin } = app;
    for (const path of ["/api/music/tracks/..%2fsecret/audio", "/api/music/tracks/abc/audio", "/api/music/session?token=x", "/../package.json", "/%2e%2e/package.json"]) {
      expect(await get(port, path)).toBe(404);
    }
    const response = await fetch(`${origin}/api/music/tracks`);
    expect(response.status, app.errors()).toBe(200);
    const library = await response.json();
    location = library.location;
    expect(library.tracks).toEqual([]);
    expect(existsSync(location)).toBe(true);
    const occupied = start("launch", "--production", "--port", String(port));
    expect((await occupied.closed)[0]).not.toBe(0);
    expect(occupied.errors()).toContain(String(port));
    expect(await get(port, "/api/music/tracks")).toBe(200);
  } finally {
    await app.stop();
  }
  expect(existsSync(location)).toBe(false);
  await expect(get(app.port, "/api/music/tracks")).rejects.toThrow();
});

it("经同源入口流式导入合成音频、去重、读回原字节并删除", async () => {
  // 8 kHz 单声道 16 位，250 ms。非寻址管道输出的 WAV 长度未知，不能用来验证完整文件。
  const audio = Buffer.alloc(44 + 4000);
  audio.write("RIFF");
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  for (let i = 44; i < audio.length; i += 2) audio.writeInt16LE(i % 40 < 20 ? 800 : -800, i);
  const app = await launch("--production");
  try {
    const { origin } = app;
    const session = await fetch(`${origin}/api/music/session`);
    const { token } = await session.json();
    const displayName = "合成音 #1.wav";
    const headers = { origin, "x-music-token": token, "x-music-name": encodeURIComponent(displayName) };
    const url = `${origin}/api/music/tracks`;
    const id = createHash("sha256").update(audio).digest("hex");
    for (const status of [201, 200]) {
      const imported = await fetch(url, { method: "POST", headers, body: audio });
      expect(imported.status).toBe(status);
      expect(await imported.json()).toMatchObject({ id, displayName, format: "wav", sizeBytes: audio.byteLength });
    }
    const listed = await fetch(url);
    expect(await listed.json()).toMatchObject({ tracks: [{ id, analysis: null }] });
    const retrieved = await fetch(`${url}/${id}/audio`);
    expect(retrieved.headers.get("content-type")).toBe("audio/wav");
    expect(audio.equals(Buffer.from(await retrieved.arrayBuffer()))).toBe(true);
    expect((await fetch(`${url}/${id}`, { method: "DELETE", headers })).status).toBe(204);
    expect((await fetch(`${url}/${id}/audio`)).status).toBe(404);
  } finally {
    await app.stop();
  }
});

function wav250() {
  const audio = Buffer.alloc(44 + 4000);
  audio.write("RIFF");
  audio.writeUInt32LE(audio.length - 8, 4);
  audio.write("WAVEfmt ", 8);
  audio.writeUInt32LE(16, 16);
  audio.writeUInt16LE(1, 20);
  audio.writeUInt16LE(1, 22);
  audio.writeUInt32LE(8000, 24);
  audio.writeUInt32LE(16000, 28);
  audio.writeUInt16LE(2, 32);
  audio.writeUInt16LE(16, 34);
  audio.write("data", 36);
  audio.writeUInt32LE(audio.length - 44, 40);
  for (let i = 44; i < audio.length; i += 2) audio.writeInt16LE(i % 40 < 20 ? 800 : -800, i);
  return audio;
}

it("拍谱缓存按曲目、算法版本与解码基准校验，列表派生可跟拍状态", async () => {
  const audio = wav250();
  const app = await launch("--production");
  try {
    const { origin } = app;
    const { token } = await (await fetch(`${origin}/api/music/session`)).json();
    const url = `${origin}/api/music/tracks`;
    const headers = { origin, "x-music-token": token, "x-music-name": "wav.wav" };
    const id = createHash("sha256").update(audio).digest("hex");
    expect((await fetch(url, { method: "POST", headers, body: audio })).status).toBe(201);
    const beat = { index: 0, timeMs: 10, strength: 1, confidence: 1 };
    const map = { schemaVersion: 1, trackId: id, analyzerVersion: ANALYZER_VERSION,
      timebase: { origin: "pcm-start", sampleRate: 8000, frames: 2000 },
      segments: [{ startMs: 0, endMs: 250, bpm: 120, anchorIndex: 0,
        beats: [beat, { ...beat, index: 2, timeMs: 100 }] }] };
    const put = (body: unknown, extra: Record<string, string> = {}) => fetch(`${url}/${id}/beatmap`,
      { method: "PUT", headers: { ...headers, ...extra }, body: JSON.stringify(body) });

    expect((await put(map, { "x-music-token": "" })).status).toBe(403);
    expect((await put({ ...map, trackId: "a".repeat(64) })).status).toBe(400);
    expect((await put({ ...map, analyzerVersion: "old" })).status).toBe(400);
    expect((await put({ ...map, timebase: { ...map.timebase, frames: 16000 } })).status).toBe(400);
    expect((await put(map)).status).toBe(204);
    expect(await (await fetch(`${url}/${id}/beatmap`)).json()).toEqual(map);
    expect(await (await fetch(url)).json()).toMatchObject({ tracks: [{ id, analysis:
      { analyzerVersion: ANALYZER_VERSION, status: "rhythm" } }] });

    const quiet = { ...map, segments: [] };
    expect((await put(quiet)).status).toBe(204);
    expect(await (await fetch(url)).json()).toMatchObject({ tracks: [{ id, analysis: { status: "background" } }] });
    expect((await fetch(`${url}/${id}`, { method: "DELETE", headers })).status).toBe(204);
    expect((await fetch(`${url}/${id}/beatmap`)).status).toBe(404);
  } finally {
    await app.stop();
  }
});

it("曲库回环端口不接受浏览器直接访问或伪造代理头，IPC 断开即关闭", async () => {
  const service = start("service");
  const path = "/api/music/tracks";
  const handshake = once(service.child, "message");
  const [message] = await Promise.race([handshake, service.closed]);
  const port = message?.port;
  try {
    expect(port, service.errors()).toBeGreaterThan(0);
    expect(await get(port, path)).toBe(403);
    expect(await get(port, path, { "x-music-proxy": "fake" })).toBe(403);
    expect(await get(port, path, { "x-music-proxy": message.secret, Host: `localhost:${port}` })).toBe(403);
  } finally {
    await service.stop();
  }
  await expect(get(port, path)).rejects.toThrow();
});
