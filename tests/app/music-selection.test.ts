import { expect, it } from "vitest";
import { MusicSelection } from "../../src/app/music-selection";
import type { MusicStore, MusicTrack } from "../../src/model/types";

const file = new Blob(["abc"], { type: "audio/wav" });
const track: MusicTrack = { id: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  displayName: "demo.wav", format: "wav", sizeBytes: 3, durationMs: 500, importedAt: "2026-12-13T00:00:00.000Z" };
const ref = `library:${track.id}`;
function setup() {
  const tracks: MusicTrack[] = [];
  let writes = 0;
  const store: MusicStore = {
    async list() { return { location: "test", tracks: tracks.map(t => ({ ...t, analysis: null })) }; },
    async audio() { return file; },
    async upload() { writes++; tracks.push(track); return track; },
    async remove() { tracks.length = 0; },
    async beatmap() { return null; },
    async saveBeatmap() {},
  };
  const selection = new MusicSelection(store, async () => file, async (blob, _signal, options) => {
    expect(await blob.text()).toBe("abc");
    expect(await options.cached ?? null).toBeNull();
  });
  return { selection, tracks, store, writes: () => writes };
}

it("保存才入库，本地配置失败后重试只提交选择；相同内容复用原名", async () => {
  const { selection, writes } = setup();
  await selection.importFile(file, "demo.wav");
  expect(selection.id).toBe(ref);
  expect(writes()).toBe(0);
  await selection.persist();
  await selection.persist();
  expect(writes()).toBe(1);
  await selection.importFile(file, "别名.wav");
  await selection.persist();
  expect(selection.name).toBe(track.displayName);
  expect(writes()).toBe(1);
});

it("旧曲只读，显式迁入才会写库，移除引用不是删除", async () => {
  const { selection, tracks, writes } = setup();
  const old = "music_20261213-0000-4000-8000-000000000001";
  await selection.restore(old, "old.wav");
  expect(selection.id).toBe(old);
  expect(writes()).toBe(0);
  await selection.migrate();
  await selection.persist();
  await expect(selection.deleteTrack(track.id, ref)).rejects.toThrow(/移除/);
  selection.clear();
  expect(tracks).toEqual([track]);
  await selection.deleteTrack(track.id, "");
  expect(tracks).toEqual([]);
});

it("先选 A 再选 B 时，迟到的 A 不得覆盖 B", async () => {
  const { selection, store } = setup();
  const late = Promise.withResolvers<Blob>();
  store.audio = async id => id === track.id ? late.promise : file;
  const a = selection.choose(track);
  const b = { ...track, id: "b".repeat(64), displayName: "B.wav" };
  await selection.choose(b);
  late.resolve(file);
  await expect(a).rejects.toMatchObject({ name: "AbortError" });
  expect(selection.id).toBe(`library:${b.id}`);
});

it("断写保留草稿；服务端返回错误哈希时不采用", async () => {
  const { selection, store } = setup();
  await selection.importFile(file, "demo.wav");
  store.upload = async () => { throw new Error("空间不足"); };
  await expect(selection.persist()).rejects.toThrow(/空间不足/);
  expect(selection.id).toBe(ref);
  store.upload = async () => ({ ...track, id: "a".repeat(64) });
  await expect(selection.persist()).rejects.toThrow(/不匹配/);
});

it("切换失败保留原曲，不自动重解码", async () => {
  const tracks: MusicTrack[] = [];
  let decodes = 0;
  const store: MusicStore = {
    async list() { return { location: "test", tracks: tracks.map(t => ({ ...t, analysis: null })) }; },
    async audio() { return file; },
    async upload() { tracks.push(track); return track; },
    async remove() { tracks.length = 0; },
    async beatmap() { return null; },
    async saveBeatmap() {},
  };
  const selection = new MusicSelection(store, async () => file, async () => {
    if (++decodes === 2) throw new Error("坏音频");
  });
  await selection.choose(track);
  const other = { ...track, id: "b".repeat(64), displayName: "B.wav" };
  await expect(selection.choose(other)).rejects.toThrow("坏音频");
  expect(decodes).toBe(2);
  expect(selection.id).toBe(ref);
  expect(selection.name).toBe(track.displayName);
});

it("reloadCurrent 用保留的未保存文件恢复，不改选择也不重新取库", async () => {
  const { selection, store } = setup();
  let fetches = 0;
  const audio = store.audio.bind(store);
  store.audio = async (...args) => { fetches++; return audio(...args); };
  await selection.importFile(file, "demo.wav");
  const before = { id: selection.id, name: selection.name };
  await selection.reloadCurrent();
  expect(fetches).toBe(0);
  expect({ id: selection.id, name: selection.name }).toEqual(before);
});
it("接受 M4A 扩展名或音频 MIME，拒绝其他格式且保持原格式可用", async () => {
  const { selection } = setup();
  for (const [name, type] of [["Growl.m4a", "audio/mp4"], ["Growl.m4a", "audio/x-m4a"],
    ["Growl.m4a", "audio/m4a"], ["Growl.m4a", ""], ["Growl.m4a", "text/plain"], ["改名.bin", "audio/mp4"]] as const) {
    await expect(selection.importFile(new Blob(["abc"], { type }), name)).resolves.toBeUndefined();
    expect(selection.id).toBe(ref);
  }
  for (const name of ["demo.mp3", "demo.wav", "demo.ogg", "DEMO.M4A"]) {
    await expect(selection.importFile(new Blob(["abc"], { type: "" }), name)).resolves.toBeUndefined();
  }
  await expect(selection.importFile(new Blob(["abc"], { type: "text/plain" }), "Growl.txt"))
    .rejects.toThrow("请选择 MP3、WAV、OGG 或 M4A 音乐");
});
