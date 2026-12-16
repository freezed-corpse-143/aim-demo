import { describe, expect, it } from "vitest";
import { createSession } from "../../src/app/session";
import { buildRound, spawnerFromParams } from "../../src/app/round";
import { computeStats } from "../../src/model/metrics";
import { mulberry32 } from "../../src/model/prng";
import type { Clock, StorageLike } from "../../src/model/types";
import { createLocalStore } from "../../src/store/local";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

function clockHarness() {
  let now = 0;
  let next = 0;
  const frames = new Map<number, (tMs: number) => void>();
  const clock: Clock = {
    now: () => now,
    requestFrame: (callback) => {
      const id = ++next;
      frames.set(id, callback);
      return id;
    },
    cancelFrame: (id) => { frames.delete(id); },
  };
  return {
    clock,
    advance(ms: number) {
      const steps = Math.ceil(ms / (1000 / 120));
      for (let i = 0; i < steps; i++) {
        now += 1000 / 120;
        const current = [...frames.values()];
        frames.clear();
        for (const frame of current) frame(now);
      }
    },
  };
}

describe("training to history", () => {
  it("records a hit and an empty click, then persists matching result stats", async () => {
    const time = clockHarness();
    const seed = 42;
    const params = { ...defaultTraining(), durationSec: 10 };
    const sessionConfig = {
      durationMs: 10_000, countdownMs: 0,
      runId: "run-integration",
      settings: defaultSettings(),
      canvas: { w: 800, h: 600 }, params,
      spawner: spawnerFromParams(params, seed), seed,
    };
    const session = createSession({ clock: time.clock, rng: mulberry32(seed) }, sessionConfig);
    session.start();
    time.advance(40);
    const first = session.snapshot().frame.targets[0]!;
    session.moveBy(first.x - 400, first.y - 300);
    expect(session.click()).toBe(true);
    session.moveBy(-10000, -10000);
    expect(session.click()).toBe(false);
    expect(session.snapshot().frame.hud.accuracy).toBe(0.5);
    time.advance(10_100);
    const result = session.snapshot().result!;
    expect(result).not.toBeNull();
    const built = buildRound({
      result, session: sessionConfig, settings: defaultSettings(),
      canvas: { w: 800, h: 600, dpr: 1 },
      startedAt: "2026-12-12T10:00:00.000Z",
    });
    expect(built.issues).toEqual([]);
    const data = new Map<string, string>();
    const storage: StorageLike = {
      get length() { return data.size; },
      key: (index) => [...data.keys()][index] ?? null,
      getItem: (key) => data.get(key) ?? null,
      setItem: (key, value) => { data.set(key, value); },
      removeItem: (key) => { data.delete(key); },
    };
    const rounds = createLocalStore(storage).rounds;
    await rounds.add(built.round);
    const saved = (await rounds.list())[0]!;
    expect(saved.misses).toBe(0);
    expect(saved.hits).toHaveLength(1);
    expect(saved.clicks).toBe(2);
    expect(computeStats(saved).accuracy).toBe(0.5);
  });
});
