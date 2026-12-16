import { fork } from "node:child_process";
import { createReadStream } from "node:fs";
import { realpath, rm, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import type { ViteDevServer } from "vite";
import { closeServer, deadline, gateway, json, listen, stopSignal, type Backend, type GatewayHandler } from "./http.ts";

const ROOT = resolve(import.meta.dirname, "..");
const HANDSHAKE_MS = deadline("AIM_HANDSHAKE_MS", 5_000);
const STOP_MS = deadline("AIM_STOP_MS", 5_000);
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".wav": "audio/wav", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2",
  // M24/M25 内置 Lua 脚本与可选运行时 wasm；许可声明文本随发行目录提供。
  ".lua": "text/plain; charset=utf-8", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};

let appRoot: Promise<string> | undefined;

async function serveDist(req: IncomingMessage, res: ServerResponse) {
  const path = req.url?.split("?", 1)[0];
  if (!path || !["GET", "HEAD"].includes(req.method ?? "") || !/^\/(?:[\w-]+\/)*(?:[\w-][\w.-]*)?$/.test(path)) {
    return json(res, 404, { code: "not_found" });
  }
  // 只解析项目根：祖先目录若是链接也能正常拼接；dist 自身仍须是真实目录，不能借链接放行。
  appRoot ??= realpath(ROOT);
  const file = join(await appRoot, "dist", path === "/" ? "index.html" : path);
  const type = TYPES[extname(file)];
  // 候选路径必须与真实路径逐字相同：dist 或其中任一段是链接（含指向 dist 内）都不放行。
  if (!type || await realpath(file) !== file) return json(res, 404, { code: "not_found" });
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
  let settled = false;
  // 子进程卡在开库或取锁时不该让请求一直等：握手超时就标记离线并强停。
  const handshake = setTimeout(() => {
    if (settled) return;
    offline();
    child.kill("SIGKILL");
  }, HANDSHAKE_MS);
  child.once("message", (message: Backend) => {
    if (settled) return; // 已判离线（超时/断开）：迟到的握手不复活后端
    settled = true;
    clearTimeout(handshake);
    target = message;
    if (message.root) root = message.root;
    ready.resolve();
  });
  function offline() {
    settled = true;
    clearTimeout(handshake);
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
      // 子进程卡在关库/关流时不让退出流程永挂：超时强停；仍等 exit 再收尾。
      const kill = setTimeout(() => child.kill("SIGKILL"), STOP_MS);
      return closed.promise.finally(() => clearTimeout(kill));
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
  let vite: ViteDevServer | undefined;
  let handle: GatewayHandler | undefined;
  // 先挂处理器再监听：端口一开放就必有应答，就绪前的窗口期回 503 而不是让请求悬挂。
  server.on("request", (req, res) => {
    if (!handle) return json(res, 503, { code: "unavailable" });
    handle(req, res, () => {
      if (vite) vite.middlewares(req, res);
      else serveDist(req, res).catch(() => json(res, 404, { code: "not_found" }));
    }).catch(() => json(res, 503, { code: "unavailable" }));
  });
  const port = await listen(server, Number(values.port));
  const library = startLibrary(!!values["test-library"]);
  try {
    if (!values.production) {
      // 发行包只含 dist 和服务，不安装 Vite。
      vite = await (await import("vite")).createServer({
        root: ROOT, server: { middlewareMode: true, hmr: { server }, cors: false },
      });
    }
    handle = gateway(port, library.backend);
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
