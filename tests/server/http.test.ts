import { execFileSync, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { ANALYZER_VERSION } from "../../src/model/music-library";
import { mediaTool } from "../../server/media.ts";

function start(script: string, args: string[] = [], env: Record<string, string> = {}, root = ".") {
  const child = fork(join(root, "server", `${script}.ts`), ["--test-library", ...args], {
    silent: true, execArgv: [], env: { ...process.env, AIM_MUSIC_DIR: "invalid-relative-directory", ...env },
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
  return launchWith({}, ...args);
}

async function launchWith(env: Record<string, string>, ...args: string[]) {
  return launchIn(".", env, ...args);
}

/** 从指定目录（仓库外副本或链接路径）启动启动器，用于发行页面路径的验证。 */
async function launchIn(root: string, env: Record<string, string>, ...args: string[]) {
  const app = start("launch", ["--port", "0", ...args], env, root);
  for await (const line of createInterface({ input: app.child.stdout! })) {
    const match = /^http:\/\/localhost:(\d+)\/$/.exec(line);
    if (match) return { ...app, port: Number(match[1]), origin: `http://127.0.0.1:${match[1]}` };
  }
  throw new Error(app.errors() || "启动器未报告页面端口");
}

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>(resolve => server.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("无法取得空闲端口");
  return address.port;
}

/**
 * 端口状态：状态码、"refused"（尚未监听）或 "hang"（连上但永不回应）。
 * 这里的定时器只用来判定"连上但无响应"，跨进程网络无法用假时钟驱动，故必须用真实时间。
 */
function probe(port: number) {
  const { promise, resolve } = Promise.withResolvers<number | "hang" | "refused">();
  const req = request({ host: "127.0.0.1", port, path: "/", headers: { Host: `localhost:${port}` } }, res => {
    res.resume();
    resolve(res.statusCode ?? 0);
  });
  req.on("error", () => resolve("refused"));
  req.end();
  const timer = setTimeout(() => {
    req.destroy();
    resolve("hang");
  }, 1_500);
  return promise.finally(() => clearTimeout(timer));
}

const START_DEADLINE_MS = 10_000;

/**
 * 等端口给出可接受应答：未监听时每 15 ms 重试一次（跨进程启动无法用假时钟），
 * 总时长有上限；只有"连上但永不应答"和超时才算失败。
 */
async function waitForStatus(port: number, accept: (status: number) => boolean) {
  const deadline = Date.now() + START_DEADLINE_MS;
  while (Date.now() < deadline) {
    const status = await probe(port);
    if (status === "hang") return status;
    if (status !== "refused" && accept(status)) return status;
    await new Promise<void>(done => setTimeout(done, 15));
  }
  return "timeout" as const;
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
    const occupied = start("launch", ["--production", "--port", String(port)]);
    expect((await occupied.closed)[0]).not.toBe(0);
    expect(occupied.errors()).toContain(String(port));
    expect(await get(port, "/api/music/tracks")).toBe(200);
  } finally {
    await app.stop();
  }
  expect(existsSync(location)).toBe(false);
  await expect(get(app.port, "/api/music/tracks")).rejects.toThrow();
});

it("子进程不完成 IPC 握手时请求立刻 503，退出仍干净", async () => {
  const app = await launchWith({ AIM_HANDSHAKE_MS: "1" }, "--production");
  try {
    expect(await get(app.port!, "/api/music/tracks")).toBe(503);
    expect(await get(app.port!, "/api/music/tracks")).toBe(503);
  } finally {
    await app.stop();
  }
  await expect(get(app.port!, "/api/music/tracks")).rejects.toThrow();
});

it("强制停子进程后仍清理自报的临时根并释放端口", async () => {
  const app = await launchWith({ AIM_STOP_MS: "1" }, "--production");
  let location: string;
  try {
    location = (await (await fetch(`${app.origin}/api/music/tracks`)).json()).location;
    expect(existsSync(location)).toBe(true);
  } finally {
    await app.stop();
  }
  expect(existsSync(location)).toBe(false);
  await expect(get(app.port!, "/api/music/tracks")).rejects.toThrow();
});

it("端口一开放就应答，启动窗口里的请求不会挂住", async () => {
  const port = await freePort();
  const app = start("launch", ["--port", String(port)]);
  // 开发模式要先起 Vite，listen 与 request 处理器之间的窗口最长，最容易复现挂起。
  try {
    // 首答是窗口期的 503 还是已就绪的 200 都合格；不合格的是"连上但永不应答"。
    const first = await waitForStatus(port, () => true);
    expect([200, 503]).toContain(first);
    expect(await waitForStatus(port, status => status === 200)).toBe(200);
  } finally {
    await app.stop();
  }
});

it("验音内部超时回 503，不把可解码的文件判成损坏", async () => {
  const app = await launchWith({ AIM_VERIFY_MS: "1" }, "--production");
  try {
    const { origin } = app;
    const { token } = await (await fetch(`${origin}/api/music/session`)).json();
    const response = await fetch(`${origin}/api/music/tracks`, {
      method: "POST",
      headers: { origin, "x-music-token": token, "x-music-name": "wav.wav" },
      body: wav250(),
    });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ code: "unavailable" });
  } finally {
    await app.stop();
  }
});

it("500 诊断只写固定操作与错误码，不带库路径或令牌", async () => {
  const audio = wav250();
  const app = await launch("--production");
  let location = "";
  let token = "";
  try {
    const { origin } = app;
    ({ token } = await (await fetch(`${origin}/api/music/session`)).json());
    const url = `${origin}/api/music/tracks`;
    const headers = { origin, "x-music-token": token, "x-music-name": "wav.wav" };
    const id = createHash("sha256").update(audio).digest("hex");
    expect((await fetch(url, { method: "POST", headers, body: audio })).status).toBe(201);
    // 超过 4 MiB 的拍谱缓存 → readHandle 抛 io/500，确定的 5xx 路径。
    ({ location } = await (await fetch(url)).json());
    await writeFile(join(location, id, "beats-v1.json"), Buffer.alloc(4 * 1024 ** 2 + 1, 0x61));
    const response = await fetch(`${url}/${id}/beatmap`);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ code: "io" });
  } finally {
    await app.stop();
  }
  // 停服务后等 stdio 关闭再检查已收集诊断，等不到就按时限失败，不会无限挂住。
  if (!app.child.stderr!.closed) await once(app.child.stderr!, "close", { signal: AbortSignal.timeout(5_000) });
  expect(app.errors()).toContain("曲库读取失败：io（500）");
  expect(app.errors()).not.toContain(location);
  expect(app.errors()).not.toContain(token);
});

/** 仓库外最小副本：只带运行 server 需要的文件，绝不碰项目 dist。 */
async function copyApp(root: string) {
  for (const dir of ["server", "src/model", "dist/assets", "dist/scripts", "dist/licenses"]) {
    await mkdir(join(root, dir), { recursive: true });
  }
  for (const name of await readdir(join(resolve(import.meta.dirname, "..", ".."), "server"))) {
    if (name.endsWith(".ts")) {
      await copyFile(join(resolve(import.meta.dirname, "..", ".."), "server", name), join(root, "server", name));
    }
  }
  for (const name of ["music-library.ts", "types.ts"]) {
    await copyFile(join(resolve(import.meta.dirname, "..", ".."), "src/model", name), join(root, "src/model", name));
  }
  await copyFile(join(resolve(import.meta.dirname, "..", ".."), "package.json"), join(root, "package.json"));
  await writeFile(join(root, "dist", "index.html"), "<!doctype html><title>dist</title>");
  await writeFile(join(root, "dist", "page.html"), "<!doctype html><title>page</title>");
  await writeFile(join(root, "dist", "scripts", "uniform.lua"), "-- uniform\n");
  await writeFile(join(root, "dist", "assets", "app.wasm"), Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));
  await writeFile(join(root, "dist", "licenses", "wasmoon.txt"), "wasmoon license\n");
  await writeFile(join(root, "dist", "unknown.bin"), "not allowed\n");
}

it("发行页面按项目根解析：dist 及其内部链接都不放行", async () => {
  const base = await mkdtemp(join(await realpath(tmpdir()), "aim-dist-"));
  try {
    const app = join(base, "app");
    await copyApp(app);
    // Windows 上文件软链接需要特权，改用子目录 junction 指向自造的外部目录。
    await mkdir(join(base, "outside"));
    await writeFile(join(base, "outside", "leak.html"), "<!doctype html><title>outside</title>");
    await symlink(join(base, "outside"), join(app, "dist", "leak"), "junction");

    const served = await launchIn(app, {}, "--production");
    try {
      expect(await get(served.port, "/")).toBe(200);
      expect(await get(served.port, "/page.html")).toBe(200);
      expect(await get(served.port, "/leak/leak.html")).toBe(404);
    } finally {
      await served.stop();
    }

    // 祖先目录是链接：解析项目根之后仍能正常服务。
    await symlink(app, join(base, "alias"), "junction");
    const aliased = await launchIn(join(base, "alias"), {}, "--production");
    try {
      expect(await get(aliased.port, "/")).toBe(200);
    } finally {
      await aliased.stop();
    }

    // dist 自身是链接：必须拒绝，不能顺着链接放行。
    await rename(join(app, "dist"), join(app, "real-dist"));
    await symlink(join(app, "real-dist"), join(app, "dist"), "junction");
    const linked = await launchIn(app, {}, "--production");
    try {
      expect(await get(linked.port, "/")).toBe(404);
    } finally {
      await linked.stop();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

it("发行静态资源放行同源 Lua、WASM 与许可文本，未知扩展/路径与链接仍拒绝", async () => {
  const base = await mkdtemp(join(await realpath(tmpdir()), "aim-assets-"));
  try {
    const app = join(base, "app");
    await copyApp(app);
    await mkdir(join(base, "outside"));
    await writeFile(join(base, "outside", "leak.lua"), "-- outside\n");
    await writeFile(join(base, "outside", "leak.wasm"), "outside wasm");
    await writeFile(join(base, "outside", "leak.txt"), "outside text");
    await symlink(join(base, "outside"), join(app, "dist", "leak"), "junction");

    const served = await launchIn(app, {}, "--production");
    try {
      const { origin, port } = served;
      const lua = await fetch(`${origin}/scripts/uniform.lua`);
      expect(lua.status).toBe(200);
      expect(lua.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await lua.text()).toBe("-- uniform\n");

      const wasmBytes = Buffer.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]);
      const wasm = await fetch(`${origin}/assets/app.wasm`);
      expect(wasm.status).toBe(200);
      expect(wasm.headers.get("content-type")).toBe("application/wasm");
      expect(Buffer.from(await wasm.arrayBuffer())).toEqual(wasmBytes);

      const notice = await fetch(`${origin}/licenses/wasmoon.txt`);
      expect(notice.status).toBe(200);
      expect(notice.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await notice.text()).toBe("wasmoon license\n");

      const head = await fetch(`${origin}/scripts/uniform.lua`, { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength("-- uniform\n")));

      expect(await get(port, "/assets/missing.wasm")).toBe(404);
      expect(await get(port, "/scripts/unknown.lua")).toBe(404);
      expect(await get(port, "/unknown.bin")).toBe(404);
      expect(await get(port, "/leak/leak.lua")).toBe(404);
      expect(await get(port, "/leak/leak.wasm")).toBe(404);
      expect(await get(port, "/leak/leak.txt")).toBe(404);
      expect(await get(port, "/../package.json")).toBe(404);
    } finally {
      await served.stop();
    }
  } finally {
    await rm(base, { recursive: true, force: true });
  }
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

async function m4a500() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "aim-m4a-"));
  try {
    const path = join(dir, "sample.m4a");
    execFileSync(await mediaTool("ffmpeg", new AbortController().signal),
      ["-n", "-v", "error", "-f", "lavfi", "-i", "sine=duration=0.5", "-c:a", "aac", "-f", "ipod", path]);
    return await readFile(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

it("经同源入口导入 M4A 并以 audio/mp4 读回原字节", async () => {
  const audio = await m4a500();
  const app = await launch("--production");
  try {
    const { origin } = app;
    const { token } = await (await fetch(`${origin}/api/music/session`)).json();
    const headers = { origin, "x-music-token": token, "x-music-name": "Growl.m4a" };
    const url = `${origin}/api/music/tracks`;
    const id = createHash("sha256").update(audio).digest("hex");
    const imported = await fetch(url, { method: "POST", headers, body: audio });
    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({ id, displayName: "Growl.m4a", format: "m4a" });
    const retrieved = await fetch(`${url}/${id}/audio`);
    expect(retrieved.headers.get("content-type")).toBe("audio/mp4");
    expect(audio.equals(Buffer.from(await retrieved.arrayBuffer()))).toBe(true);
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
