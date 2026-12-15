import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants } from "node:fs";
import type { BigIntStats, ReadStream } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { isAbsolute, join, parse, relative, resolve, sep } from "node:path";
import { ANALYZER_VERSION, isBeatMap, isMusicTrack } from "../src/model/music-library.ts";
import type { BeatMap, MusicLibrary, MusicTrack } from "../src/model/types.ts";
import { LibraryError } from "./library-error.ts";
import { verifyMedia } from "./media.ts";

export { LibraryError };

interface ImportResult {
  track: MusicTrack;
  created: boolean;
}

export interface DiskLibrary {
  list(): Promise<MusicLibrary>;
  beatmap(id: string): Promise<BeatMap | null>;
  saveBeatmap(id: string, raw: unknown): Promise<void>;
  importTrack(input: AsyncIterable<Uint8Array>, displayName: string, signal: AbortSignal): Promise<ImportResult>;
  audio(id: string): Promise<{ stream: ReadStream; format: MusicTrack["format"]; sizeBytes: number }>;
  remove(id: string): Promise<void>;
  close(): Promise<void>;
}

const ID = /^[0-9a-f]{64}$/;
const TEMP = /^\.aim-(upload|delete)-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OWNED = /^(source\.(tmp|mp3|ogg|wav|m4a)|meta\.json|beats-v1\.json)$/;
const MAX_BYTES = 64 * 1024 ** 2;
const MAX_BEATMAP = 4 * 1024 ** 2;

function diskError(error: unknown) {
  if (error instanceof LibraryError) return error;
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  switch (code) {
    case "ENOENT": return new LibraryError("not_found", 404);
    case "EEXIST": case "EADDRINUSE": case "EBUSY": return new LibraryError("busy", 409);
    case "EACCES": case "EPERM": case "ELOOP": case "ENOTDIR": return new LibraryError("forbidden", 403);
    case "ENOSPC": case "EDQUOT": return new LibraryError("no_space", 507);
    default: return new LibraryError("io", 500);
  }
}

async function checked(path: string, kind: "file" | "directory") {
  const info = await lstat(path, { bigint: true });
  if ((kind === "file" ? !info.isFile() || info.nlink !== 1n : !info.isDirectory())
    || relative(path, await realpath(path))) throw new LibraryError("forbidden", 403);
  return info;
}

async function readHandle(path: string, limit: number) {
  const before = await checked(path, "file");
  if (before.size > limit) throw new LibraryError("io", 500);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat({ bigint: true });
    if (info.dev !== before.dev || info.ino !== before.ino || info.nlink !== 1n || info.size !== before.size) {
      throw new LibraryError("forbidden", 403);
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function prepareRoot(path: string) {
  if (!path || !isAbsolute(path) || /(^|[\\/])\.\.([\\/]|$)|\0/.test(path)
    || (process.platform === "win32" && !/^[a-z]:[\\/]/i.test(path))) throw new LibraryError("forbidden", 403);
  const root = resolve(path);
  const drive = parse(root).root;
  const fromProject = relative(resolve(import.meta.dirname, ".."), root);
  if (root === drive || !(isAbsolute(fromProject) || fromProject.startsWith(`..${sep}`))) {
    throw new LibraryError("forbidden", 403);
  }
  // 逐级检查后再创建下一层，避免 recursive mkdir 经父目录联接写到库外。
  let current = drive;
  for (const part of root.slice(drive.length).split(sep)) {
    current = join(current, part);
    try {
      await lstat(current);
    } catch (error) {
      if (diskError(error).code !== "not_found") throw error;
      await mkdir(current, { mode: 0o700 });
    }
    await checked(current, "directory");
  }
  return root;
}

/** 仅删除已知普通文件；不递归，不追踪用户放入的目录、硬链接或联接。 */
async function ownedFiles(dir: string) {
  await checked(dir, "directory");
  const names = await readdir(dir);
  for (const name of names) {
    if (!OWNED.test(name)) throw new LibraryError("forbidden", 403);
    await checked(join(dir, name), "file");
  }
  return names;
}

async function discard(dir: string) {
  const names = await ownedFiles(dir);
  for (const name of names) await unlink(join(dir, name));
  await rmdir(dir);
}

/**
 * 只回收本库自己写的拍谱临时文件：精确文件名 + 普通文件 + 单链接 + 大小上限；其余一律不动。
 * 缺失即返回；链接、非普通文件、权限等异常照常上报，不吞无关错误。
 */
async function discardBeatmapTemp(dir: string) {
  const temp = join(dir, "beats-v1.tmp");
  let size: bigint;
  try {
    size = (await checked(temp, "file")).size;
  } catch (error) {
    if (diskError(error).code === "not_found") return;
    throw error;
  }
  if (size > BigInt(MAX_BEATMAP)) return;
  await unlink(temp);
}

async function receive(path: string, input: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  const file = await open(path, "wx", 0o600);
  const hash = createHash("sha256");
  let sizeBytes = 0;
  async function write() {
    signal.throwIfAborted();
    for await (const chunk of input) {
      signal.throwIfAborted();
      sizeBytes += chunk.byteLength;
      if (sizeBytes > MAX_BYTES) throw new LibraryError("too_large", 413);
      hash.update(chunk);
      await file.writeFile(chunk);
    }
    signal.throwIfAborted();
    if (!sizeBytes) throw new LibraryError("invalid", 400);
    await file.sync();
    return { id: hash.digest("hex"), sizeBytes };
  }
  // 网络停在下一块时也能关闭库，不能让迭代器控制关停时间。
  const aborted = Promise.withResolvers<never>();
  const cancel = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await Promise.race([write(), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", cancel);
    await file.close();
  }
}

export async function openLibrary(path: string): Promise<DiskLibrary> {
  const lock = createServer(socket => socket.destroy());
  let root: string;
  let identity: BigIntStats;
  try {
    root = await prepareRoot(path);
    identity = await checked(root, "directory");
    // 用目录本身的设备与文件号作互斥键；进程意外退出时由系统释放，不抢删陈旧 PID 文件。
    const key = `aim-music-${identity.dev}-${identity.ino}`;
    lock.listen(process.platform === "win32" ? `\\\\.\\pipe\\${key}` : `\0${key}`);
    await once(lock, "listening");
    for (const name of await readdir(root)) {
      if (!TEMP.test(name)) continue;
      try {
        await discard(join(root, name));
      } catch (error) {
        if (diskError(error).code !== "forbidden") throw error;
      }
    }
  } catch (error) {
    if (lock.listening) lock.close();
    throw diskError(error);
  }

  const stop = new AbortController();
  const pending = new Set<Promise<unknown>>();
  const readers = new Map<ReadStream, string>();
  const deleting = new Set<string>();
  const saving = new Set<string>();
  let publishing: { id: string; result: Promise<ImportResult> } | undefined;
  let uploads = 0;
  let closing: Promise<void> | undefined;

  async function operation<T>(action: () => Promise<T>): Promise<T> {
    if (stop.signal.aborted) throw new LibraryError("unavailable", 503);
    const task = (async () => {
      const info = await checked(root, "directory");
      if (info.dev !== identity.dev || info.ino !== identity.ino) throw new LibraryError("forbidden", 403);
      stop.signal.throwIfAborted();
      return action();
    })();
    pending.add(task);
    try {
      return await task;
    } catch (error) {
      throw diskError(error);
    } finally {
      pending.delete(task);
    }
  }

  function durationMatches(frames: number, sampleRate: number, durationMs: number) {
    const decoded = frames * 1000 / sampleRate;
    return Math.abs(decoded - durationMs) <= Math.max(200, durationMs * 0.02);
  }

  /** 缓存坏了只当未命中，不影响曲目可用性。 */
  async function readBeatmap(id: string, durationMs: number): Promise<BeatMap | null> {
    let handle;
    try {
      handle = await readHandle(join(root, id, "beats-v1.json"), MAX_BEATMAP);
    } catch (error) {
      if (diskError(error).code === "not_found") return null;
      throw error;
    }
    try {
      const raw: unknown = JSON.parse(await handle.readFile("utf8"));
      if (!isBeatMap(raw, id, ANALYZER_VERSION) || !durationMatches(raw.timebase.frames,
        raw.timebase.sampleRate, durationMs)) return null;
      return raw;
    } catch {
      return null;
    } finally {
      await handle.close();
    }
  }

  async function trackInfo(id: string): Promise<MusicTrack> {
    if (!ID.test(id)) throw new LibraryError("invalid", 400);
    const dir = join(root, id);
    await checked(dir, "directory");
    const meta = await readHandle(join(dir, "meta.json"), 16 * 1024);
    let data: unknown;
    try {
      data = JSON.parse(await meta.readFile("utf8"));
    } finally {
      await meta.close();
    }
    if (!isMusicTrack(data) || data.id !== id) throw new LibraryError("io", 500);
    const { displayName, format, sizeBytes, durationMs, importedAt } = data;
    const source = await checked(join(dir, `source.${format}`), "file");
    if (source.size !== BigInt(sizeBytes)) throw new LibraryError("io", 500);
    return { id, displayName, format, sizeBytes, durationMs, importedAt };
  }

  async function upload(input: AsyncIterable<Uint8Array>, displayName: string, signal: AbortSignal) {
    if (!displayName.trim() || displayName.length > 512 || /[\\/\x00-\x1f]/.test(displayName)) {
      throw new LibraryError("invalid", 400);
    }
    // 允许两个请求流式求哈希；同内容共享正在进行的发布，不同内容不排队验音。
    if (uploads >= 2) throw new LibraryError("busy", 429);
    const temp = join(root, `.aim-upload-${randomUUID()}`);
    const source = join(temp, "source.tmp");
    let staged = false;
    uploads++;
    try {
      signal.throwIfAborted();
      await mkdir(temp, { mode: 0o700 });
      staged = true;
      await checked(temp, "directory");
      const { id, sizeBytes } = await receive(source, input, signal);
      const target = join(root, id);
      if (deleting.has(id)) throw new LibraryError("busy", 409);
      if (publishing) {
        if (publishing.id !== id) throw new LibraryError("busy", 429);
        return { track: (await publishing.result).track, created: false };
      }
      async function publish() {
        const existing = await lstat(target).catch(error => {
          if (diskError(error).code !== "not_found") throw error;
          return null;
        });
        if (existing) return { track: await trackInfo(id), created: false };
        const media = await verifyMedia(() => readHandle(source, sizeBytes), signal);
        const track = { id, displayName, sizeBytes, ...media, importedAt: new Date().toISOString() };
        await checked(temp, "directory");
        await rename(source, join(temp, `source.${track.format}`));
        await writeFile(join(temp, "meta.json"), JSON.stringify(track), { flag: "wx", mode: 0o600, flush: true });
        signal.throwIfAborted();
        await rename(temp, target);
        staged = false;
        return { track, created: true };
      }
      publishing = { id, result: publish() };
      try {
        return await publishing.result;
      } finally {
        publishing = undefined;
      }
    } catch (error) {
      if (signal.aborted) throw new LibraryError("invalid", 400);
      throw error;
    } finally {
      uploads--;
      if (staged) await discard(temp);
    }
  }

  async function close() {
    stop.abort();
    await Promise.allSettled(pending);
    await Promise.all(Array.from(readers.keys(), stream => {
      const done = once(stream, "close");
      stream.destroy();
      return done;
    }));
    const closed = once(lock, "close");
    lock.close();
    await closed;
  }

  return {
    beatmap: id => operation(async () => {
      const track = await trackInfo(id);
      return readBeatmap(id, track.durationMs);
    }),
    saveBeatmap: (id, raw) => operation(async () => {
      // 同一首曲的保存与删除都在同步段登记：先到者生效，另一方拿 409 而不是互相踩。
      if (deleting.has(id) || saving.has(id)) throw new LibraryError("busy", 409);
      saving.add(id);
      try {
        // 先确认是本库曲目，再按需回收上一次写失败的残片。
        const track = await trackInfo(id);
        if (!isBeatMap(raw, id, ANALYZER_VERSION) || !durationMatches(raw.timebase.frames,
          raw.timebase.sampleRate, track.durationMs)) throw new LibraryError("invalid", 400);
        const body = Buffer.from(JSON.stringify(raw));
        if (body.length > MAX_BEATMAP) throw new LibraryError("invalid", 413);
        const dir = join(root, id);
        const temp = join(dir, "beats-v1.tmp");
        await discardBeatmapTemp(dir);
        // open 独占创建在清理 try 之外：EEXIST 说明残片无法确认归属，绝不能删它。
        const handle = await open(temp, "wx", 0o600).catch(error => {
          throw diskError(error);
        });
        let committed = false;
        try {
          try {
            await handle.writeFile(body);
            await handle.sync();
          } finally {
            await handle.close();
          }
          await rename(temp, join(dir, "beats-v1.json"));
          committed = true;
        } catch (error) {
          throw diskError(error);
        } finally {
          // 只清本次 open 成功、由自己创建的文件；写入/同步/关闭/改名失败都不留残片。
          if (!committed) await unlink(temp).catch(() => undefined);
        }
      } finally {
        saving.delete(id);
      }
    }),
    list: () => operation(async () => {
      const tracks: MusicLibrary["tracks"] = [];
      for (const id of await readdir(root)) {
        if (!ID.test(id) || deleting.has(id)) continue;
        try {
          const track = await trackInfo(id);
          const map = await readBeatmap(id, track.durationMs).catch(() => null);
          tracks.push({ ...track, analysis: map &&
            { analyzerVersion: map.analyzerVersion, status: map.segments.length ? "rhythm" : "background" } });
        } catch (error) {
          // 损坏或消失的单项不掩盖其余曲目；不修复、不覆盖原文件。
          if (!(error instanceof SyntaxError || error instanceof LibraryError || diskError(error).code === "not_found")) throw error;
        }
      }
      return { location: root, tracks };
    }),
    importTrack: (input, name, signal) => operation(() => upload(input, name, AbortSignal.any([signal, stop.signal]))),
    audio: id => operation(async () => {
      const { format, sizeBytes } = await trackInfo(id);
      const file = await readHandle(join(root, id, `source.${format}`), sizeBytes);
      if (deleting.has(id)) {
        await file.close();
        throw new LibraryError("busy", 409);
      }
      const stream = file.createReadStream();
      readers.set(stream, id);
      stream.once("close", () => readers.delete(stream));
      return { stream, format, sizeBytes };
    }),
    remove: id => operation(async () => {
      if (deleting.has(id) || saving.has(id) || publishing?.id === id || Array.from(readers.values()).includes(id)) {
        throw new LibraryError("busy", 409);
      }
      deleting.add(id);
      try {
        const track = await trackInfo(id);
        const dir = join(root, id);
        await discardBeatmapTemp(dir);
        const names = await ownedFiles(dir);
        const source = `source.${track.format}`;
        if (names.some(name => name !== source && name !== "meta.json" && name !== "beats-v1.json")) {
          throw new LibraryError("forbidden", 403);
        }
        const trash = join(root, `.aim-delete-${randomUUID()}`);
        await rename(dir, trash);
        try {
          if (names.includes("beats-v1.json")) await unlink(join(trash, "beats-v1.json"));
          await unlink(join(trash, source));
        } catch (error) {
          await rename(trash, dir);
          throw error;
        }
        await unlink(join(trash, "meta.json"));
        await rmdir(trash);
      } finally {
        deleting.delete(id);
      }
    }),
    close: () => closing ??= close(),
  };
}
