import { fork } from "node:child_process";
import { createReadStream } from "node:fs";
import { realpath, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import type { ViteDevServer } from "vite";
import { closeServer, gateway, json, listen, stopSignal, type Backend } from "./http.ts";

const ROOT = resolve(import.meta.dirname, "..");
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".wav": "audio/wav", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
};

async function serveDist(req: IncomingMessage, res: ServerResponse) {
  const path = req.url?.split("?", 1)[0];
  if (!path || !["GET", "HEAD"].includes(req.method ?? "") || !/^\/(?:[\w-]+\/)*(?:[\w-][\w.-]*)?$/.test(path)) {
    return json(res, 404, { code: "not_found" });
  }
  const file = join(ROOT, "dist", path === "/" ? "index.html" : path);
  const type = TYPES[extname(file)];
  if (!type || relative(file, await realpath(file))) return json(res, 404, { code: "not_found" });
  const info = await stat(file);
  if (!info.isFile()) return json(res, 404, { code: "not_found" });
  res.writeHead(200, { "Content-Type": type, "Content-Length": info.size });
  if (req.method === "HEAD") res.end();
  else await pipeline(createReadStream(file), res);
}

function startLibrary(test: boolean) {
  if (test) delete process.env.AIM_MUSIC_DIR;
  const child = fork(new URL("./service.ts", import.meta.url), test ? ["--test-library"] : [], { execArgv: [] });
  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let target: Backend | undefined;
  let root: string | undefined;
  child.once("message", (message: Backend) => {
    target = message;
    if (message.root) root = message.root;
    ready.resolve();
  });
  function offline() {
    target = undefined;
    ready.resolve();
  }
  child.once("disconnect", offline);
  child.once("error", () => {
    offline();
    if (!child.pid) closed.resolve();
  });
  // Windows 上主动断开 IPC 后，子进程仍会发 exit，但不一定再发 close。
  child.once("exit", () => {
    offline();
    closed.resolve();
  });
  return {
    async backend() {
      await ready.promise;
      return target;
    },
    close() {
      if (child.connected) child.disconnect();
      return closed.promise;
    },
    /** 进程树被强杀时子进程来不及清理，启动器兜底删掉自己的临时根。 */
    async clean() {
      if (!root) return;
      await rm(root, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

async function main() {
  const { values } = parseArgs({ options: {
    port: { type: "string", default: "5173" }, production: { type: "boolean" }, "test-library": { type: "boolean" },
  } });
  if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) throw new Error("端口必须为 0–65535 的整数");
  const stopped = stopSignal();
  const server = createServer();
  const port = await listen(server, Number(values.port));
  const library = startLibrary(!!values["test-library"]);
  let vite: ViteDevServer | undefined;
  try {
    if (!values.production) {
      // 发行包只含 dist 和服务，不安装 Vite。
      vite = await (await import("vite")).createServer({
        root: ROOT, server: { middlewareMode: true, hmr: { server }, cors: false },
      });
    }
    const handle = gateway(port, library.backend);
    server.on("request", (req, res) => {
      handle(req, res, () => {
        if (vite) vite.middlewares(req, res);
        else serveDist(req, res).catch(() => json(res, 404, { code: "not_found" }));
      }).catch(() => json(res, 503, { code: "unavailable" }));
    });
    process.stdout.write(`http://localhost:${port}/\n`);
    await stopped;
  } finally {
    await Promise.all([closeServer(server), library.close(), vite?.close()]);
    await library.clean();
  }
}

try {
  await main();
} catch (error) {
  if (error instanceof Error && "code" in error && error.code === "EADDRINUSE" && "port" in error) {
    process.stderr.write(`页面端口 ${error.port} 已占用；请关闭占用程序或显式选择 --port。\n`);
  } else {
    process.stderr.write("启动失败：请检查 --port、--production、--test-library 参数及开发环境。\n");
  }
  process.exitCode = 1;
} finally {
  if (process.connected) process.disconnect();
}
