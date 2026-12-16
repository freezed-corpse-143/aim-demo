import { describe, expect, it } from "vitest";
import type { CrosshairPreset, Round, StorageLike } from "../../src/model/types";
import { clearLocalData, createLocalStore, ROUND_CAP, STORAGE_KEYS } from "../../src/store/local";
import { defaultSettings, defaultTarget } from "../../src/store/migrations";

function mem(reverseKeys = false): { storage: StorageLike; data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
      get length() {
        return data.size;
      },
      key(index) {
        const keys = [...data.keys()];
        if (reverseKeys) keys.reverse();
        return keys[index] ?? null;
      },
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => {
        data.set(key, value);
      },
      removeItem: (key) => {
        data.delete(key);
      },
    },
  };
}

/** 读失败之外只让 setItem 抛错，用于验证写入错误冒泡。 */
function denied(storage: StorageLike): StorageLike {
  return {
    get length() {
      return storage.length;
    },
    key: (index) => storage.key(index),
    getItem: (key) => storage.getItem(key),
    removeItem: (key) => storage.removeItem(key),
    setItem: () => {
      throw new Error("storage denied");
    },
  };
}

function makeRound(id: string): Round {
  return {
    id,
    schemaVersion: 1,
    mode: "balls",
    startedAt: "2026-12-11T20:31:00.000Z",
    durationMs: 60_000,
    params: {
      durationSec: 60,
      radiusPx: 16,
      areaW: 0.6,
      areaH: 0.6,
      refreshDelayMs: 0,
      preset: "standard",
    },
    canvas: { w: 1440, h: 900, dpr: 1 },
    input: { sensitivity: 0.42, dpi: 800, yawPerCountDeg: 0.07 },
    calibration: null,
    seed: 1,
    crosshairId: "ch_standard_cyan",
    spawner: {
      schemaVersion: 1,
      id: "sp_default",
      name: "默认 · 命中即刷",
      timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
      lifetime: { ms: null, countsAsMiss: false },
      placement: {
        strategy: "uniform",
        region: { cx: 0.5, cy: 0.5, w: 0.6, h: 0.6 },
        minDistancePx: 120,
      },
      size: { radiusPx: 16 },
      targetPick: "weighted",
      targets: [defaultTarget()],
      seed: 1,
    },
    hitSoundPackId: "hs_click",
    hitFxId: "fx_standard",
    logId: null,
    clicks: 2,
    hits: [{ x: 0.5, y: 0.5, rt: 300 }],
  };
}

function makeCrosshair(id: string): CrosshairPreset {
  const line = {
    visible: true,
    segments: 4 as const,
    lengthPx: 6,
    thicknessPx: 2,
    offsetPx: 3,
    opacity: 1,
    rotationDeg: 0 as const,
  };
  return {
    schemaVersion: 1,
    id,
    name: id,
    color: "#00FFFF",
    scaleWithResolution: true,
    outline: { enabled: false, thicknessPx: 1, opacity: 1 },
    dot: { visible: true, thicknessPx: 2, opacity: 1 },
    inner: line,
    outer: line,
    error: {
      movement: { enabled: false, multiplierPxPerPx: 0 },
      firing: { enabled: false, multiplierPxPerPx: 0 },
    },
  };
}

const roundKey = (id: string) => `${STORAGE_KEYS.rounds}:${id}`;
const presetKey = (id: string) => `${STORAGE_KEYS.crosshairs}:${id}`;

describe("local store · full reset", () => {
  it("removes only this app's keys, including per-record entries", () => {
    const { storage, data } = mem();
    for (const key of Object.values(STORAGE_KEYS)) data.set(key, "saved");
    data.set(roundKey("r1"), "null");
    data.set(presetKey("c1"), "{}");
    data.set("other-app", "keep");
    clearLocalData(storage);
    expect([...data.keys()]).toEqual(["other-app"]);
  });
});

describe("local store · settings", () => {
  it("returns documented defaults when nothing is stored", async () => {
    const { storage } = mem();
    const settings = await createLocalStore(storage).settings.load();
    expect(settings.calibration).toBeNull();
    expect(settings.logSampleHz).toBe(120);
    expect(settings.yawPerCountDeg).toBe(0.07);
    expect(settings.sensitivity).toBe(0.42);
    expect(settings.dpi).toBe(800);
  });

  it("旧设置显式 0/60/120 采样率原样保留", async () => {
    for (const hz of [0, 60, 120] as const) {
      const { storage, data } = mem();
      data.set(STORAGE_KEYS.settings, JSON.stringify({ ...defaultSettings(), logSampleHz: hz }));
      expect((await createLocalStore(storage).settings.load()).logSampleHz).toBe(hz);
    }
  });

  it("falls back to defaults on corrupt JSON", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.settings, "{ not json");
    const settings = await createLocalStore(storage).settings.load();
    expect(settings.sensitivity).toBe(0.42);
  });

  it("旧设置缺少轨迹字段时补默认值并保留已有字段", async () => {
    const { storage, data } = mem();
    const preferences = { ...defaultSettings().preferences! } as Record<string, unknown>;
    delete preferences.trailMode;
    delete preferences.trailLengthPx;
    delete preferences.trailLengthMs;
    preferences.trail = true;
    data.set(STORAGE_KEYS.settings, JSON.stringify({ ...defaultSettings(), preferences }));
    const settings = await createLocalStore(storage).settings.load();
    expect(settings.preferences).toMatchObject({
      trail: true, trailMode: "hit", trailLengthPx: 300, trailLengthMs: 150,
    });
  });

  it("round-trips saved settings", async () => {
    const { storage } = mem();
    const store = createLocalStore(storage);
    const current = await store.settings.load();
    current.sensitivity = 1.25;
    current.audio.muted = true;
    await store.settings.save(current);
    const reloaded = await store.settings.load();
    expect(reloaded.sensitivity).toBe(1.25);
    expect(reloaded.audio.muted).toBe(true);
  });
});

describe("local store · rounds", () => {
  it("旧局的到期漏球缺失时保留未知，普通旧局补 0", async () => {
    const { storage, data } = mem();
    const old = makeRound("old");
    const unknown = {
      ...makeRound("unknown"),
      spawner: { ...old.spawner, targets: [{ ...defaultTarget(), lifetimeMs: 100, countsAsMiss: true }] },
    };
    data.set(STORAGE_KEYS.rounds, JSON.stringify([unknown, old]));
    const listed = await createLocalStore(storage).rounds.list();
    expect(listed.map((r) => r.misses)).toEqual([null, 0]);
  });

  it("新局的漏球数跨加载仍保留", async () => {
    const { storage } = mem();
    const rounds = createLocalStore(storage).rounds;
    await rounds.add({ ...makeRound("new"), misses: 3 });
    expect((await rounds.list())[0].misses).toBe(3);
  });

  it("lists newest first", async () => {
    const { storage } = mem();
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(makeRound("r1"));
    await rounds.add(makeRound("r2"));
    expect((await rounds.list()).map((r) => r.id)).toEqual(["r2", "r1"]);
  });

  it("同一 tick 两个独立 store 的 add 都不会丢失", async () => {
    const { storage } = mem();
    const a = createLocalStore(storage);
    const b = createLocalStore(storage);
    await Promise.all([a.rounds.add(makeRound("a")), b.rounds.add(makeRound("b"))]);
    expect((await a.rounds.list()).map((r) => r.id).sort()).toEqual(["a", "b"]);
  });

  it("两个独立 store 各并发 20 条，重读全在", async () => {
    const { storage } = mem();
    const a = createLocalStore(storage);
    const b = createLocalStore(storage);
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => a.rounds.add(makeRound(`a${i}`))),
      ...Array.from({ length: 20 }, (_, i) => b.rounds.add(makeRound(`b${i}`))),
    ]);
    const ids = (await a.rounds.list()).map((r) => r.id);
    expect(ids).toHaveLength(40);
    expect(new Set(ids)).toEqual(new Set([
      ...Array.from({ length: 20 }, (_, i) => `a${i}`),
      ...Array.from({ length: 20 }, (_, i) => `b${i}`),
    ]));
  });

  it("旧数组只读合并，新局在前且旧顺序不变", async () => {
    const { storage, data } = mem();
    const legacyJson = JSON.stringify([makeRound("r2"), makeRound("r1")]);
    data.set(STORAGE_KEYS.rounds, legacyJson);
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(makeRound("r3"));
    expect((await rounds.list()).map((r) => r.id)).toEqual(["r3", "r2", "r1"]);
    expect(data.get(STORAGE_KEYS.rounds)).toBe(legacyJson);
  });

  it("同 id 覆盖旧数组记录并置顶", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.rounds, JSON.stringify([makeRound("r2"), makeRound("r1")]));
    const rounds = createLocalStore(storage).rounds;
    await rounds.add({ ...makeRound("r1"), clicks: 9 });
    const list = await rounds.list();
    expect(list.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(list[0].clicks).toBe(9);
  });

  it("枚举顺序不影响新局排序", async () => {
    const { storage } = mem(true);
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(makeRound("r1"));
    await rounds.add(makeRound("r2"));
    await rounds.add(makeRound("r3"));
    expect((await rounds.list()).map((r) => r.id)).toEqual(["r3", "r2", "r1"]);
  });

  it("键 id 与记录 id 不一致时忽略该记录", async () => {
    const { storage, data } = mem();
    data.set(roundKey("wrong"), JSON.stringify({ order: 99, value: makeRound("actual") }));
    expect(await createLocalStore(storage).rounds.list()).toEqual([]);
  });

  it("存储超过 200 时 list 逻辑封顶", async () => {
    const { storage, data } = mem();
    for (let i = 0; i < ROUND_CAP + 1; i++) {
      data.set(roundKey(`r${i}`), JSON.stringify({ order: i + 1, value: makeRound(`r${i}`) }));
    }
    const list = await createLocalStore(storage).rounds.list();
    expect(list).toHaveLength(ROUND_CAP);
    expect(list[0].id).toBe(`r${ROUND_CAP}`);
  });

  it("未超额时 add 不逐条解析已有记录", async () => {
    const { storage } = mem();
    await createLocalStore(storage).rounds.add(makeRound("r1"));
    let reads = 0;
    const counted: StorageLike = {
      get length() { return storage.length; },
      key: (index) => storage.key(index),
      getItem: (key) => {
        reads++;
        return storage.getItem(key);
      },
      setItem: (key, value) => storage.setItem(key, value),
      removeItem: (key) => storage.removeItem(key),
    };
    await createLocalStore(counted).rounds.add(makeRound("r2"));
    // 只读旧数组键判断是否需要淘汰，不逐条读取 r1。
    expect(reads).toBe(1);
  });

  it("caps history at 200 and drops the oldest", async () => {
    const { storage } = mem();
    const rounds = createLocalStore(storage).rounds;
    for (let i = 0; i < ROUND_CAP + 5; i++) await rounds.add(makeRound(`r${i}`));
    const stored = await rounds.list();
    expect(stored).toHaveLength(ROUND_CAP);
    expect(stored[0].id).toBe(`r${ROUND_CAP + 4}`);
    expect(stored.at(-1)!.id).toBe("r5");
    expect(stored.some((r) => r.id === "r0")).toBe(false);
  });

  it("200 封顶淘汰最旧旧记录并写墓碑", async () => {
    const { storage, data } = mem();
    const legacy = Array.from({ length: ROUND_CAP }, (_, i) => makeRound(`r${ROUND_CAP - 1 - i}`));
    data.set(STORAGE_KEYS.rounds, JSON.stringify(legacy));
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(makeRound("new"));
    const stored = await rounds.list();
    expect(stored).toHaveLength(ROUND_CAP);
    expect(stored[0].id).toBe("new");
    expect(stored.at(-1)!.id).toBe("r1");
    expect(stored.some((r) => r.id === "r0")).toBe(false);
    expect(data.get(roundKey("r0"))).toBe("null");
  });

  it("普通超额只删逐条键，不写墓碑", async () => {
    const { storage, data } = mem();
    const rounds = createLocalStore(storage).rounds;
    for (let i = 0; i < ROUND_CAP + 1; i++) await rounds.add(makeRound(`r${i}`));
    expect(data.get(roundKey("r0"))).toBeUndefined();
    expect(data.get(roundKey("r1"))).toBeDefined();
    expect(await rounds.list()).toHaveLength(ROUND_CAP);
  });

  it("returns [] for corrupt history and keeps writing", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.rounds, "[{ broken");
    const rounds = createLocalStore(storage).rounds;
    expect(await rounds.list()).toEqual([]);
    await rounds.add(makeRound("r1"));
    expect((await rounds.list()).map((r) => r.id)).toEqual(["r1"]);
  });

  it("drops unusable entries from a mixed array", async () => {
    const { storage, data } = mem();
    data.set(
      STORAGE_KEYS.rounds,
      JSON.stringify([42, null, {}, makeRound("r1")]),
    );
    const list = await createLocalStore(storage).rounds.list();
    expect(list.map((r) => r.id)).toEqual(["r1"]);
  });

  it("rejects a denied round write instead of reporting success", async () => {
    const { storage } = mem();
    await expect(createLocalStore(denied(storage)).rounds.add(makeRound("r1")))
      .rejects.toThrow("本地存储写入失败");
  });

  it("rejects a denied preset write so the settings page can report it", async () => {
    const { storage } = mem();
    await expect(createLocalStore(denied(storage)).crosshairs.put(makeCrosshair("a")))
      .rejects.toThrow("本地存储写入失败");
  });

  it("rejects unsafe legacy miss counts instead of reporting fabricated accuracy", async () => {
    const { storage, data } = mem();
    const legacy = makeRound("old");
    legacy.spawner.targets = [{ ...defaultTarget(), lifetimeMs: 100, countsAsMiss: true }];
    data.set(STORAGE_KEYS.rounds, JSON.stringify([{ ...legacy, misses: Number.MAX_SAFE_INTEGER + 1 }]));
    expect((await createLocalStore(storage).rounds.list())[0].misses).toBeNull();
  });

  it("清空历史只删 rounds 范围，逆序枚举也不漏键", async () => {
    const { storage, data } = mem(true);
    data.set(STORAGE_KEYS.rounds, JSON.stringify([makeRound("old")]));
    data.set(roundKey("old"), "null");
    data.set(roundKey("r1"), JSON.stringify({ order: 1, value: makeRound("r1") }));
    data.set(roundKey("r2"), JSON.stringify({ order: 2, value: makeRound("r2") }));
    data.set(STORAGE_KEYS.crosshairs, JSON.stringify([makeCrosshair("keep")]));
    const rounds = createLocalStore(storage).rounds;
    await rounds.clear();
    expect(await rounds.list()).toEqual([]);
    expect(data.has(STORAGE_KEYS.rounds)).toBe(false);
    expect([...data.keys()].some((key) => key.startsWith(`${STORAGE_KEYS.rounds}:`))).toBe(false);
    expect(data.has(STORAGE_KEYS.crosshairs)).toBe(true);
  });
});

describe("local store · presets", () => {
  it("puts, lists, replaces by id and removes", async () => {
    const { storage } = mem();
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.put(makeCrosshair("a"));
    await crosshairs.put(makeCrosshair("b"));
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["a", "b"]);

    const renamed = { ...makeCrosshair("a"), name: "改名" };
    await crosshairs.put(renamed);
    const afterPut = await crosshairs.list();
    expect(afterPut).toHaveLength(2);
    expect(afterPut[0].name).toBe("改名");

    await crosshairs.remove("a");
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["b"]);
  });

  it("枚举顺序不影响预设顺序", async () => {
    const { storage } = mem(true);
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.put(makeCrosshair("a"));
    await crosshairs.put(makeCrosshair("b"));
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["a", "b"]);
  });

  it("预设键 id 与记录 id 不一致时忽略该记录", async () => {
    const { storage, data } = mem();
    data.set(presetKey("wrong"), JSON.stringify({ order: 1, value: makeCrosshair("actual") }));
    expect(await createLocalStore(storage).crosshairs.list()).toEqual([]);
  });

  it("两个独立 store 各并发 20 个预设，重读全在", async () => {
    const { storage } = mem();
    const a = createLocalStore(storage);
    const b = createLocalStore(storage);
    await Promise.all([
      ...Array.from({ length: 20 }, (_, i) => a.crosshairs.put(makeCrosshair(`a${i}`))),
      ...Array.from({ length: 20 }, (_, i) => b.crosshairs.put(makeCrosshair(`b${i}`))),
    ]);
    const ids = (await a.crosshairs.list()).map((p) => p.id);
    expect(ids).toHaveLength(40);
    expect(new Set(ids)).toEqual(new Set([
      ...Array.from({ length: 20 }, (_, i) => `a${i}`),
      ...Array.from({ length: 20 }, (_, i) => `b${i}`),
    ]));
  });

  it("旧数组只读合并，覆盖旧 id 保持原位置", async () => {
    const { storage, data } = mem();
    const legacyJson = JSON.stringify([makeCrosshair("old1"), makeCrosshair("old2")]);
    data.set(STORAGE_KEYS.crosshairs, legacyJson);
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.put({ ...makeCrosshair("old1"), name: "新名" });
    const list = await crosshairs.list();
    expect(list.map((p) => p.id)).toEqual(["old1", "old2"]);
    expect(list[0].name).toBe("新名");
    expect(data.get(STORAGE_KEYS.crosshairs)).toBe(legacyJson);
  });

  it("删除旧数组里的预设写墓碑且不复活", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.crosshairs, JSON.stringify([makeCrosshair("a"), makeCrosshair("b")]));
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.remove("a");
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["b"]);
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["b"]);
    expect(data.get(presetKey("a"))).toBe("null");
  });

  it("删除逐条预设只删键，不写墓碑", async () => {
    const { storage, data } = mem();
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.put(makeCrosshair("a"));
    await crosshairs.remove("a");
    expect((await crosshairs.list()).map((p) => p.id)).toEqual([]);
    expect(data.has(presetKey("a"))).toBe(false);
  });

  it("新预设追加在旧数组之后", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.crosshairs, JSON.stringify([makeCrosshair("old")]));
    const { crosshairs } = createLocalStore(storage);
    await crosshairs.put(makeCrosshair("new"));
    expect((await crosshairs.list()).map((p) => p.id)).toEqual(["old", "new"]);
  });

  it("keeps preset categories in separate keys", async () => {
    const { storage } = mem();
    const { crosshairs, spawners, hitFx } = createLocalStore(storage);
    await crosshairs.put(makeCrosshair("ch"));
    await spawners.put(makeRound("x").spawner);
    await hitFx.put({
      schemaVersion: 1,
      id: "fx",
      marker: {
        enabled: true,
        color: "#FFFFFF",
        scaleFrom: 1,
        scaleTo: 1.4,
        rotateDeg: 0,
        durationMs: 120,
        easing: "easeOut",
        style: "cross",
      },
      ring: {
        enabled: false,
        fromScale: 1,
        toScale: 1,
        widthPx: 1,
        durationMs: 100,
        easing: "linear",
      },
      burst: {
        enabled: false,
        count: 0,
        speedPxPerSec: 0,
        spreadDeg: 0,
        gravityPxPerSec2: 0,
        lifetimeMs: 0,
        sizePx: 0,
      },
      freezeMs: 0,
      shakePx: 0,
    });
    expect(await crosshairs.list()).toHaveLength(1);
    expect((await spawners.list()).map((p) => p.id)).toEqual(["sp_default"]);
    expect((await hitFx.list()).map((p) => p.id)).toEqual(["fx"]);
  });

  it("returns [] for corrupt preset JSON", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.crosshairs, "nope");
    expect(await createLocalStore(storage).crosshairs.list()).toEqual([]);
  });
});

describe("local store · meta", () => {
  it("is null before install and round-trips after save", async () => {
    const { storage } = mem();
    const { meta } = createLocalStore(storage);
    expect(await meta.load()).toBeNull();
    await meta.save({
      schemaVersion: 1,
      installedAt: "2026-12-11T00:00:00.000Z",
      appVersion: "0.1.0",
    });
    const loaded = await meta.load();
    expect(loaded?.appVersion).toBe("0.1.0");
  });

  it("returns null for corrupt meta", async () => {
    const { storage, data } = mem();
    data.set(STORAGE_KEYS.meta, "[]");
    expect(await createLocalStore(storage).meta.load()).toBeNull();
  });
});
