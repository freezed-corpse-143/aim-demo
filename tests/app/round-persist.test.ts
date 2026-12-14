import { describe, expect, it } from "vitest";
import { persistRound } from "../../src/app/round-persist";
import { createLogger, memorySink } from "../../src/app/logger";
import { spawnerFromParams } from "../../src/app/round";
import type { LogStore, Round, RoundStore, SessionConfig, SessionResult, Settings } from "../../src/model/types";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

const session: SessionConfig = (() => {
  const params = defaultTraining();
  return {
    durationMs: 60_000,
    countdownMs: 3000,
    canvas: { w: 800, h: 600 },
    params,
    spawner: spawnerFromParams(params, 42),
    seed: 42,
  };
})();

const result: SessionResult = {
  durationMs: 60_007,
  hits: [{ x: 0.5, y: 0.25, rt: 200, targetId: "t1", targetSpecId: "t_standard", tMs: 200 }],
  clicks: 3,
  seed: 42,
  targetsSeen: 2,
  misses: 0,
  log: {
    schemaVersion: 1,
    roundId: "",
    sampleHz: 60,
    inputHz: 90,
    durationMs: 60_007,
    columns: {
      t: new Int32Array(2),
      px: new Int16Array(2),
      py: new Int16Array(2),
      tx: new Int16Array(2),
      ty: new Int16Array(2),
      targetId: new Uint8Array(2),
      flags: new Uint8Array(2),
    },
    events: [],
    dropped: 0,
  },
};

function settings(over: Partial<Settings> = {}): Settings {
  return { ...defaultSettings(), ...over };
}

function memoryRounds(): RoundStore & { added: Round[] } {
  const added: Round[] = [];
  return {
    added,
    list: async () => added,
    add: async (round) => { added.push(round); },
    clear: async () => { added.length = 0; },
  };
}

function memoryLogs(fail = false): LogStore & { puts: string[]; pruned: number[] } {
  const puts: string[] = [];
  const pruned: number[] = [];
  return {
    puts,
    pruned,
    put: async (id) => {
      if (fail) throw new Error("QuotaExceededError");
      puts.push(id);
    },
    get: async () => null,
    prune: async (keep) => { pruned.push(keep); return 0; },
  };
}

describe("persistRound", () => {
  it("写入成绩与行为日志，并把 logId 对齐到本局", async () => {
    const rounds = memoryRounds();
    const logs = memoryLogs();
    const persisted = await persistRound({ result, session, settings: settings(),
      canvas: { w: 800, h: 600, dpr: 2 }, logs, rounds, log: createLogger(memorySink()) });

    expect(persisted.saved).toBe(true);
    expect(rounds.added).toHaveLength(1);
    expect(logs.puts).toEqual([persisted.round.id]);
    expect(persisted.round.logId).toBe(persisted.round.id);
    // 空日志派生不出行为指标（computeBehavior 自己有测试），这里只确认走了同一条路径。
    expect(persisted.behavior).toBeNull();
  });

  it("日志写失败只降级，成绩照样落库", async () => {
    const sink = memorySink();
    const rounds = memoryRounds();
    const persisted = await persistRound({ result, session, settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 }, logs: memoryLogs(true), rounds, log: createLogger(sink) });

    expect(persisted.saved).toBe(true);
    expect(persisted.round.logId).toBeNull();
    expect(rounds.added).toHaveLength(1);
    expect(sink.entries[0]).toMatchObject({ level: "warn", event: "round.log_persist_failed" });
  });

  it("成绩写失败时返回 write-failed，但结果照样返回", async () => {
    const rounds = memoryRounds();
    rounds.add = async () => { throw new Error("storage denied"); };
    const sink = memorySink();
    const persisted = await persistRound({ result, session, settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 }, logs: memoryLogs(), rounds, log: createLogger(sink) });

    expect(persisted.saved).toBe(false);
    expect(persisted.outcome).toBe("write-failed");
    expect(persisted.round.id).toBeTruthy();
    expect(persisted.round.clicks).toBe(3);
    expect(sink.entries[0]).toMatchObject({ level: "error", event: "round.save_failed" });
  });

  it("关闭保存历史时既不写成绩也不写日志", async () => {
    const rounds = memoryRounds();
    const logs = memoryLogs();
    const persisted = await persistRound({ result, session,
      settings: settings({ preferences: { ...defaultSettings().preferences!, saveHistory: false } }),
      canvas: { w: 800, h: 600, dpr: 1 }, logs, rounds, log: createLogger(memorySink()) });

    expect(persisted.saved).toBe(false);
    expect(persisted.outcome).toBe("user-disabled");
    expect(rounds.added).toEqual([]);
    expect(logs.puts).toEqual([]);
  });

  it("校验不通过时不落库，但结果仍可展示", async () => {
    const rounds = memoryRounds();
    const broken: SessionResult = { ...result, clicks: -1 };
    const persisted = await persistRound({ result: broken, session, settings: settings(),
      canvas: { w: 800, h: 600, dpr: 1 }, logs: memoryLogs(), rounds, log: createLogger(memorySink()) });

    expect(persisted.saved).toBe(false);
    expect(persisted.outcome).toBe("validation-failed");
    expect(rounds.added).toEqual([]);
    expect(persisted.round.clicks).toBe(-1);
  });
});

it("按真实开局时间写 startedAt，并用它组成 id 前缀", async () => {
  const startedAt = "2026-12-12T10:00:00.000Z";
  const persisted = await persistRound({ result, session, settings: settings(),
    canvas: { w: 800, h: 600, dpr: 1 }, startedAt, logs: memoryLogs(),
    rounds: memoryRounds(), log: createLogger(memorySink()) });
  expect(persisted.round.startedAt).toBe(startedAt);
  expect(persisted.round.id.startsWith(String(Date.parse(startedAt)))).toBe(true);
});
