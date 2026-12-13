import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { pinTool } from "./media.ts";

const [, , ffmpeg, ffprobe] = process.argv;
if (process.argv.length !== 4 || !ffmpeg || !ffprobe) {
  throw new Error("用法：node server/trust-media.ts <ffmpeg 绝对路径> <ffprobe 绝对路径>");
}

const tools = {
  ffmpeg: await pinTool("ffmpeg", ffmpeg),
  ffprobe: await pinTool("ffprobe", ffprobe),
};
const directory = join(import.meta.dirname, ".tmp-media");
await mkdir(directory, { recursive: true, mode: 0o700 });
if (relative(directory, await realpath(directory))) throw new Error("拒绝写入链接目录");
await writeFile(join(directory, "tools.json"), JSON.stringify(tools, null, 2), { flag: "wx", mode: 0o600, flush: true });
