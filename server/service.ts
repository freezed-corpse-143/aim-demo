import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { pipeline } from "node:stream/promises";
import { closeServer, json, listen, stopSignal } from "./http.ts";
import { LibraryError, openLibrary, type DiskLibrary } from "./library.ts";

const TRACKS = "/api/music/tracks";
const MIME = { mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4" };

/**
 * 诊断只写固定的操作类别与错误码：原始 message/stack 可能带库路径或请求细节，一律不外泄。
 * LibraryError 里 5xx/507 这类服务端失败同样记一笔，便于定位。
 */
function failed(req: IncomingMessage, res: ServerResponse, error: unknown) {
  const known = error instanceof LibraryError ? error : new LibraryError("io", 500);
  if (known.status >= 500) {
    const operation = req.method === "GET" || req.method === "HEAD" ? "读取" : "写入";
    process.stderr.write(`曲库${operation}失败：${known.code}（${known.status}）\n`);
  }
  json(res, known.status, { code: known.code });
}

async function route(req: IncomingMessage, res: ServerResponse, library: DiskLibrary) {
  const { method, url } = req;
  if (url === TRACKS && method === "GET") return json(res, 200, await library.list());
  if (url === TRACKS && method === "POST") {
    const name = req.headers["x-music-name"];
    if (!name || typeof name !== "string") return json(res, 400, { code: "invalid" });
    let displayName: string;
    try {
      displayName = decodeURIComponent(name);
    } catch {
      return json(res, 400, { code: "invalid" });
    }
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    // 超限时还要回传 JSON，不能让异步迭代器提前销毁 HTTP 连接。
    const input = req.iterator({ destroyOnReturn: false });
    const { track, created } = await library.importTrack(input, displayName, controller.signal);
    return json(res, created ? 201 : 200, track);
  }
  const match = /^\/api\/music\/tracks\/([0-9a-f]{64})(\/audio|\/beatmap)?$/.exec(url ?? "");
  if (match && method === "GET" && match[2] === "/audio") {
    const audio = await library.audio(match[1]);
    res.writeHead(200, {
      "Content-Type": MIME[audio.format], "Content-Length": audio.sizeBytes, "Cache-Control": "no-store",
    });
    await pipeline(audio.stream, res);
    return;
  }
  if (match && match[2] === "/beatmap" && method === "GET") {
    const map = await library.beatmap(match[1]);
    return map ? json(res, 200, map) : json(res, 404, { code: "not_found" });
  }
  if (match && match[2] === "/beatmap" && method === "PUT") {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 4 * 1024 ** 2) return json(res, 413, { code: "invalid" });
      chunks.push(chunk as Buffer);
    }
    let raw: unknown;
    try {
      raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      return json(res, 400, { code: "invalid" });
    }
    await library.saveBeatmap(match[1], raw);
    res.writeHead(204).end();
    return;
  }
  if (match && method === "DELETE" && !match[2]) {
    await library.remove(match[1]);
    res.writeHead(204).end();
    return;
  }
  json(res, 404, { code: "not_found" });
}

function configuredRoot() {
  const { LOCALAPPDATA, AIM_MUSIC_DIR } = process.env;
  const root = AIM_MUSIC_DIR ?? (LOCALAPPDATA && join(LOCALAPPDATA, "AimDemo", "music"));
  if (!root) throw new LibraryError("invalid", 400);
  return root;
}

async function serve(root: string, stopped: Promise<void>, test = false) {
  const library = await openLibrary(root);
  const secret = randomBytes(32).toString("hex");
  const server = createServer((req, res) => {
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== `127.0.0.1:${req.socket.localPort}`
      || req.headers["x-music-proxy"] !== secret) return json(res, 403, { code: "forbidden" });
    route(req, res, library).catch(error => failed(req, res, error));
  });
  try {
    const port = await listen(server, 0);
    if (process.connected) {
      process.send?.({ port, secret, ...(test ? { root } : {}) }, error => {
        if (error && process.connected) process.disconnect();
      });
      await stopped;
    }
  } finally {
    await Promise.all([closeServer(server), library.close()]);
  }
}

/** 进程树被强杀时谁都没机会清理；下次启动只扫自己前缀且已过期一天的目录。 */
async function sweepAbandoned() {
  const base = await realpath(tmpdir());
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  for (const name of await readdir(base)) {
    if (!name.startsWith("aim-demo-music-")) continue;
    const path = join(base, name);
    if (relative(base, path) !== name) continue;
    try {
      if ((await stat(path)).mtimeMs < cutoff) await rm(path, { recursive: true, force: true });
    } catch {
      // 被占用或权限不足时留给下次启动。
    }
  }
}

async function main() {
  if (!process.connected) throw new Error("曲库须由启动器管理");
  const stopped = stopSignal();
  if (!process.argv.includes("--test-library")) return serve(configuredRoot(), stopped);
  delete process.env.AIM_MUSIC_DIR;
  await sweepAbandoned();
  const root = await mkdtemp(join(await realpath(tmpdir()), "aim-demo-music-"));
  try {
    if (relative(root, await realpath(root))) throw new LibraryError("forbidden", 403);
    await serve(root, stopped, true);
  } finally {
    if (!relative(root, await realpath(root))) await rm(root, { recursive: true, force: true });
  }
}

try {
  await main();
} catch {
  process.stderr.write("本机曲库不可用，请检查库位置和访问权限。\n");
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
