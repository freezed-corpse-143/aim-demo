import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { DiskLibrary } from "../../server/library.ts";
import { openLibrary } from "../../server/library.ts";
import { mediaTool } from "../../server/media.ts";

let sandbox: string;
let root: string;
let library: DiskLibrary;

beforeEach(async () => {
  sandbox = await mkdtemp(join(await realpath(tmpdir()), "aim-library-"));
  root = join(sandbox, "music");
  library = await openLibrary(root);
});

afterEach(async () => {
  await library.close();
  await rm(sandbox, { recursive: true, force: true });
});

async function sample(format = "wav", duration = 0.5, ...args: string[]) {
  const ffmpeg = await mediaTool("ffmpeg", new AbortController().signal);
  // 使用可寻址输出，保证 RIFF 长度写回；管道生成的 WAV 长度为 0xffffffff。
  const path = join(sandbox, `${randomUUID()}.${format}`);
  execFileSync(ffmpeg, ["-n", "-v", "error", "-f", "lavfi", "-i", `sine=duration=${duration}`,
    ...args, "-f", format, path]);
  return readFile(path);
}

function upload(bytes: Uint8Array, name = "合成音.wav") {
  return library.importTrack(Readable.from([bytes]), name, new AbortController().signal);
}

it("并发同曲仅发布一次，重试、重启、坏缓存不影响读取；读流占用时不删", async () => {
  const bytes = await sample();
  const id = createHash("sha256").update(bytes).digest("hex");
  const pair = await Promise.all([upload(bytes), upload(bytes)]);
  expect(pair.map(x => x.created).sort()).toEqual([false, true]);
  const { track } = pair[0]!;
  expect(track).toMatchObject({ id, displayName: "合成音.wav", format: "wav", durationMs: 500, sizeBytes: bytes.length });
  expect(await upload(bytes, "重命名.wav")).toEqual({ track, created: false });
  await writeFile(join(root, id, "beats-v1.json"), "{", { flag: "wx" });
  await library.close();
  library = await openLibrary(root);
  expect(await library.list()).toEqual({ location: root, tracks: [{ ...track, analysis: null }] });
  const { stream } = await library.audio(id);
  await expect(library.remove(id)).rejects.toMatchObject({ code: "busy" });
  expect(await buffer(stream)).toEqual(bytes);
  await library.remove(id);
  await expect(library.audio(id)).rejects.toMatchObject({ code: "not_found" });
  expect(await readdir(root)).not.toContain(id);
});

it("同名不同内容按实际 MP3、Ogg 容器入库", async () => {
  for (const format of ["mp3", "ogg"]) {
    const { track } = await upload(await sample(format));
    expect(track.format).toBe(format);
    expect(await readFile(join(root, track.id, `source.${format}`))).toEqual(await buffer((await library.audio(track.id)).stream));
  }
  expect((await library.list()).tracks.map(t => t.format).sort()).toEqual(["mp3", "ogg"]);
});

it("拒绝播放列表、多音轨、过短、损坏的尾帧和路径名，不发布残片", async () => {
  await expect(upload(Buffer.from("#EXTM3U\nhttps://invalid.local/song.mp3"))).rejects.toMatchObject({ code: "unsupported" });
  await expect(upload(await sample("ogg", 0.5, "-map", "0:a", "-map", "0:a"))).rejects.toMatchObject({ code: "unsupported" });
  await expect(upload(await sample("wav", 0.1))).rejects.toMatchObject({ code: "duration" });
  const wav = await sample();
  await expect(upload(wav.subarray(0, -1))).rejects.toMatchObject({ code: "decode" });
  await expect(upload(wav, "..\\song.wav")).rejects.toMatchObject({ code: "invalid" });
  expect(await readdir(root)).toEqual([]);
});

it("按多个实际分块限额；断流不发布且可重新导入", async () => {
  const block = Buffer.alloc(1024 * 1024);
  async function* oversized() {
    for (let i = 0; i <= 64; i++) yield block;
    throw new Error("不得继续读取超限正文");
  }
  const signal = new AbortController().signal;
  await expect(library.importTrack(oversized(), "x", signal)).rejects.toMatchObject({ code: "too_large" });
  async function* interrupted() {
    yield block;
    throw new Error("断流");
  }
  await expect(library.importTrack(interrupted(), "x", signal)).rejects.toMatchObject({ code: "io" });
  expect(await readdir(root)).toEqual([]);
  expect((await upload(await sample())).created).toBe(true);
});

it("库独占、取消和停机释放；重启只清理可确认的残片", async () => {
  await expect(openLibrary(root)).rejects.toMatchObject({ code: "busy" });
  const abort = new AbortController();
  async function* cancel() {
    yield Buffer.alloc(8192);
    abort.abort();
    yield Buffer.alloc(8192);
  }
  await expect(library.importTrack(cancel(), "x", abort.signal)).rejects.toMatchObject({ code: "invalid" });
  await library.close();
  const abandoned = join(root, `.aim-upload-${randomUUID()}`);
  await mkdir(abandoned);
  await writeFile(join(abandoned, "source.tmp"), "fragment");
  const unrelated = join(root, `.aim-upload-${randomUUID()}`);
  await mkdir(unrelated);
  await writeFile(join(unrelated, "mine.txt"), "keep");
  library = await openLibrary(root);
  expect(await readdir(root)).not.toContain(abandoned.split(/[\\/]/).pop());
  expect(await readFile(join(unrelated, "mine.txt"), "utf8")).toBe("keep");
});

it("拒绝根目录联接、非哈希 ID、音频硬链接与曲目联接", async () => {
  const alias = join(sandbox, "alias");
  await symlink(root, alias, "junction");
  await expect(openLibrary(join(alias, "new"))).rejects.toMatchObject({ code: "forbidden" });
  await expect(library.audio("../other")).rejects.toMatchObject({ code: "invalid" });
  const { track: { id } } = await upload(await sample());
  const dir = join(root, id);
  const outside = join(sandbox, "outside");
  await link(join(dir, "source.wav"), join(sandbox, "other.wav"));
  await expect(library.audio(id)).rejects.toMatchObject({ code: "forbidden" });
  await rename(dir, outside);
  await symlink(outside, dir, "junction");
  await expect(library.audio(id)).rejects.toMatchObject({ code: "forbidden" });
  await expect(library.remove(id)).rejects.toMatchObject({ code: "forbidden" });
  expect((await library.list()).tracks).toEqual([]);
  expect(await readdir(outside)).toContain("source.wav");
});
