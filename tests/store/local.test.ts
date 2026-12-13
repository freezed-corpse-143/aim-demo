import { describe, expect, it } from "vitest";
import type { CrosshairPreset, Round, StorageLike } from "../../src/model/types";
import { clearLocalData, createLocalStore, STORAGE_KEYS } from "../../src/store/local";
import { defaultSettings, defaultTarget } from "../../src/store/migrations";

function mem(): { storage: StorageLike; data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    storage: {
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

describe("local store · full reset", () => {
  it("removes only this app's keys, preserving other origin data", () => {
    const { storage, data } = mem();
    for (const key of Object.values(STORAGE_KEYS)) data.set(key, "saved");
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
    expect(settings.logSampleHz).toBe(60);
    expect(settings.yawPerCountDeg).toBe(0.07);
    expect(settings.sensitivity).toBe(0.42);
    expect(settings.dpi).toBe(800);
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

  it("caps history at 200 and drops the oldest", async () => {
    const { storage } = mem();
    const rounds = createLocalStore(storage).rounds;
    for (let i = 0; i < 205; i++) await rounds.add(makeRound(`r${i}`));
    const stored = await rounds.list();
    expect(stored).toHaveLength(200);
    expect(stored[0].id).toBe("r204");
    expect(stored[199].id).toBe("r5");
    expect(stored.some((r) => r.id === "r0")).toBe(false);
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

  it("surfaces a denied history write instead of pretending deletion succeeded", async () => {
    const { storage, data } = mem();
    const original = JSON.stringify([makeRound("r1")]);
    data.set(STORAGE_KEYS.rounds, original);
    const denied: StorageLike = {
      ...storage,
      setItem: () => { throw new Error("storage denied"); },
    };
    await expect(createLocalStore(denied).rounds.clear()).rejects.toThrow("storage denied");
    expect(data.get(STORAGE_KEYS.rounds)).toBe(original);
  });

  it("rejects unsafe legacy miss counts instead of reporting fabricated accuracy", async () => {
    const { storage, data } = mem();
    const legacy = makeRound("old");
    legacy.spawner.targets = [{ ...defaultTarget(), lifetimeMs: 100, countsAsMiss: true }];
    data.set(STORAGE_KEYS.rounds, JSON.stringify([{ ...legacy, misses: Number.MAX_SAFE_INTEGER + 1 }]));
    expect((await createLocalStore(storage).rounds.list())[0].misses).toBeNull();
  });

  it("clears history", async () => {
    const { storage } = mem();
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(makeRound("r1"));
    await rounds.clear();
    expect(await rounds.list()).toEqual([]);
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
