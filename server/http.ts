import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { request, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";

/**
 * 测试可用环境变量压低超时，但只在 `--test-library` 隔离模式下生效，
 * 且必须是不超过默认值的正整数：正常运行时不许被环境改长或改短。
 */
export function deadline(name: string, fallback: number) {
  if (!process.argv.includes("--test-library")) return fallback;
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 && value <= fallback ? value : fallback;
}

export async function listen(server: Server, port: number): Promise<number> {
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("无法获取回环端口");
  return address.port;
}

export function stopSignal() {
  const { promise, resolve } = Promise.withResolvers<void>();
  process.once("SIGINT", resolve);
  process.once("SIGTERM", resolve);
  process.once("disconnect", resolve);
  return promise;
}

export function closeServer(server: Server) {
  const closed = server[Symbol.asyncDispose]();
  server.closeAllConnections();
  return closed;
}

export function json(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  if (!res.req.complete) res.setHeader("Connection", "close");
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(value));
}

export type Backend = { port: number; secret: string; root?: string };

/** 同源入口：非 API 请求交给页面处理器，API 请求代理到子进程。 */
export type GatewayHandler = (req: IncomingMessage, res: ServerResponse, page: () => void) => Promise<void>;

export function gateway(port: number, backend: () => Promise<Backend | undefined>): GatewayHandler {
  const suffix = port === 80 ? "" : `:${port}`;
  const tokens = new Map(["localhost", "127.0.0.1"].map(host => [host + suffix, randomBytes(32).toString("hex")]));

  return async (req: IncomingMessage, res: ServerResponse, page: () => void) => {
    const { host, origin, referer } = req.headers;
    const token = tokens.get(host ?? "");
    if (!token || req.headersDistinct.host?.length !== 1) return json(res, 403, { code: "forbidden" });
    if (!req.url?.startsWith("/api/music")) return page();

    const write = req.method !== "GET";
    const site = req.headers["sec-fetch-site"];
    const expected = `http://${host}`;
    if ((origin !== undefined && origin !== expected) || (site !== undefined && site !== "same-origin")
      || (referer !== undefined && !referer.startsWith(expected + "/"))
      || (write && (origin !== expected || req.headers["x-music-token"] !== token))) {
      return json(res, 403, { code: "forbidden" });
    }
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (!write && req.url === "/api/music/session") return json(res, 200, { token });
    if (Number(req.headers["content-length"]) > 64 * 1024 ** 2) return json(res, 413, { code: "too_large" });
    const target = await backend();
    if (!target) return json(res, 503, { code: "unavailable" });
    if (res.destroyed) return;

    // 只重建需要的头；不转发浏览器令牌、Cookie、Host 或客户端提供的代理凭据。
    const upstream = request({
      host: "127.0.0.1", port: target.port, agent: false, method: req.method, path: req.url,
      headers: { "x-music-proxy": target.secret, "x-music-name": req.headers["x-music-name"] ?? "" },
    }, response => {
      res.writeHead(response.statusCode ?? 503, response.headers);
      pipeline(response, res).catch(() => res.destroy());
    });
    upstream.on("error", () => json(res, 503, { code: "unavailable" }));
    res.once("close", () => upstream.destroy());
    req.pipe(upstream);
  };
}
