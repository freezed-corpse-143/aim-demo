import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, isAbsolute, join, relative } from "node:path";
import type { MusicTrack } from "../src/model/types.ts";
import { deadline } from "./http.ts";
import { LibraryError } from "./library-error.ts";

type Tool = "ffmpeg" | "ffprobe";
const verified = new Map<Tool, { stamp: string; sha256: string }>();
const VERIFY_MS = deadline("AIM_VERIFY_MS", 60_000);

/** 首次使用或文件更换时重新流式计算；不把数百 MiB 的工具读入内存。 */
export async function pinTool(name: Tool, path: string, signal?: AbortSignal) {
  const filename = process.platform === "win32" ? `${name}.exe` : name;
  if (!isAbsolute(path) || basename(path) !== filename || relative(path, await realpath(path))) {
    throw new LibraryError("unavailable", 503);
  }
  const stat = await lstat(path, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new LibraryError("unavailable", 503);
  const stamp = `${path}:${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`;
  const last = verified.get(name);
  if (last?.stamp === stamp) return { path, sha256: last.sha256 };
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(path, { signal, highWaterMark: 1024 * 1024 })) hash.update(bytes);
  const sha256 = hash.digest("hex");
  verified.set(name, { stamp, sha256 });
  return { path, sha256 };
}

/** 发行目录存在时绝不切换到开发版；只允许发行清单引用同目录的固定文件名。 */
export async function mediaTool(name: Tool, signal: AbortSignal): Promise<string> {
  try {
    const bundle = join(import.meta.dirname, "media");
    const packaged = await lstat(bundle).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    const dir = packaged ? bundle : join(import.meta.dirname, ".tmp-media");
    const manifest = join(dir, "tools.json");
    const info = await lstat(manifest);
    if (!info.isFile() || info.size > 16 * 1024 || relative(manifest, await realpath(manifest))) {
      throw new LibraryError("unavailable", 503);
    }
    const entries: unknown = JSON.parse(await readFile(manifest, "utf8"));
    const entry: unknown = entries && typeof entries === "object" ? Reflect.get(entries, name) : null;
    if (!entry || typeof entry !== "object" || !("sha256" in entry) || typeof entry.sha256 !== "string"
      || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw new LibraryError("unavailable", 503);
    const path = packaged ? join(dir, process.platform === "win32" ? `${name}.exe` : name)
      : "path" in entry && typeof entry.path === "string" ? entry.path : "";
    if ((await pinTool(name, path, signal)).sha256 !== entry.sha256) throw new LibraryError("unavailable", 503);
    return path;
  } catch {
    throw new LibraryError("unavailable", 503);
  }
}

// 输入是已检查的普通文件描述符。fd: 支持寻址，但工具不能自行打开文件或网络地址。
async function run(name: Tool, fd: number, signal: AbortSignal) {
  const executable = await mediaTool(name, signal);
  signal.throwIfAborted();
  const probe = name === "ffprobe";
  const input = ["-v", "error", "-max_alloc", "67108864", "-protocol_whitelist", "fd",
    "-format_whitelist", "mp3,wav,ogg,mov,mp4,m4a", "-max_streams", "8", "-threads", "1", "-i", "fd:"];
  const args = probe
    ? [...input, "-show_entries", "format=format_name:stream=codec_type,codec_name:stream_disposition=attached_pic", "-of", "json"]
    : ["-nostdin", "-xerror", "-err_detect", "explode", ...input, "-map", "0:a:0", "-ac", "1", "-ar", "48000",
      "-c:a", "pcm_s16le", "-f", "s16le", "pipe:1"];
  const child = spawn(executable, args, {
    shell: false, windowsHide: true, stdio: [fd, "pipe", "pipe"], signal, killSignal: "SIGKILL",
    env: { SystemRoot: process.env.SystemRoot },
  });
  let bytes = 0;
  let json = "";
  let failure: LibraryError | undefined;
  const limit = probe ? 16 * 1024 : 43_200_000 * 2;
  const invalid = new LibraryError(probe ? "unsupported" : "decode", 422);
  // stdio[0] 是数字描述符，Node 的重载不再推断其余两个显式 pipe。
  const stdout = child.stdout!;
  const stderr = child.stderr!;
  stdout.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > limit) {
      failure = probe ? invalid : new LibraryError("duration", 422);
      child.kill("SIGKILL");
    } else if (probe) json += chunk.toString("utf8");
  });
  stderr.on("data", () => { failure ??= invalid; });
  stderr.on("error", () => { failure ??= invalid; });
  stdout.on("error", () => { failure ??= invalid; });
  child.on("error", () => { failure ??= new LibraryError("unavailable", 503); });
  // error/exit 不保证管道已关闭；等 close 后再允许删除临时目录或开始下一任务。
  const { promise, resolve } = Promise.withResolvers<number | null>();
  child.once("close", resolve);
  const code = await promise;
  if (failure || code !== 0) throw failure ?? invalid;
  return { bytes, json };
}

function container(json: string): MusicTrack["format"] {
  const invalid = new LibraryError("unsupported", 422);
  const info: unknown = JSON.parse(json);
  if (!info || typeof info !== "object" || !("format" in info) || !info.format || typeof info.format !== "object"
    || !("format_name" in info.format) || !("streams" in info) || !Array.isArray(info.streams)) throw invalid;
  const format = info.format.format_name;
  if (typeof format !== "string") throw invalid;
  // mov/mp4/m4a 共用同一解封装器，ffprobe 统一报告逗号分隔的名称列表。
  const names = format.split(",");
  const kind: MusicTrack["format"] | null = format === "wav" || format === "mp3" || format === "ogg"
    ? format : names.includes("mp4") || names.includes("m4a") ? "m4a" : null;
  if (!kind) throw invalid;
  let audio = 0;
  for (const stream of info.streams) {
    if (stream?.codec_type === "audio") {
      if (kind === "mp3" && stream.codec_name !== "mp3") throw invalid;
      if (kind === "m4a" && stream.codec_name !== "aac") throw invalid;
      audio++;
    } else if (stream?.codec_type !== "video" || stream.disposition?.attached_pic !== 1) throw invalid;
  }
  if (audio !== 1) throw invalid;
  return kind;
}

export async function verifyMedia(openInput: () => Promise<FileHandle>, cancel: AbortSignal) {
  const timeout = AbortSignal.timeout(VERIFY_MS);
  const signal = AbortSignal.any([cancel, timeout]);
  try {
    async function inspect(tool: Tool) {
      const file = await openInput();
      try {
        return await run(tool, file.fd, signal);
      } finally {
        await file.close();
      }
    }
    const format = container((await inspect("ffprobe")).json);
    const { bytes } = await inspect("ffmpeg");
    if (bytes % 2) throw new LibraryError("decode", 422);
    const frames = bytes / 2;
    if (frames < 9600 || frames > 43_200_000) throw new LibraryError("duration", 422);
    return { format, durationMs: frames / 48 };
  } catch (error) {
    // 客户端放弃上传不是文件问题；内部超时是工具/服务不可用，别把能解码的文件判成损坏。
    if (cancel.aborted) throw new LibraryError("invalid", 400);
    if (timeout.aborted) throw new LibraryError("unavailable", 503);
    throw error;
  }
}
