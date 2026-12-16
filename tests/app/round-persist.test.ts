import { describe, expect, it } from "vitest";
import { persistRound, queueRound } from "../../src/app/round-persist";
import { createLogger, memorySink } from "../../src/app/logger";
import { spawnerFromParams } from "../../src/app/round";
import { createLogRecorder, snapshotLogSettings } from "../../src/app/log";
import type { LogStore, Round, RoundStore, SessionConfig, SessionResult, Settings } from "../../src/model/types";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

const session: SessionConfig = (() => {
  const params = defaultTraining();
  const settings = defaultSettings();
  const spawner = spawnerFromParams(params, 42);
  return {
    durationMs: 60_000,
    runId: "run-1",
    settings,
    countdownMs: 3000,
    canvas: { w: 800, h: 600 },
    params,
    spawner,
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
  log: (() => {
    const rec = createLogRecorder(60, {
      runId: session.runId,
      canvas: { width: 800, height: 600, dpr: 1 },
      seed: 42,
      config: {
        settings: snapshotLogSettings(session.settings),
        training: session.params,
        spawner: session.spawner,
        durationMs: session.durationMs,
        countdownMs: session.countdownMs,
      },
      specs: session.spawner.targets,
    });
    rec.sample(0, 0.5, 0.5, 0);
    rec.sample(16.7, 0.5, 0.5, 0);
    return rec.finish({ durationMs: 60_007, inputHz: 90 });
  })(),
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

describe("连续训练结算", () => {
  const input = () => ({
    result, session, settings: settings(), canvas: { w: 800, h: 600, dpr: 1 },
    logs: memoryLogs(), rounds: memoryRounds(), log: createLogger(memorySink()),
  });

  it("第一轮日志尚未写完时第二轮不抢先入库，最终只展示最后一轮", async () => {
    const data = input();
    const gate = Promise.withResolvers<void>();
    data.logs.put = () => gate.promise;
    const first = queueRound(null, data);
    const second = queueRound(first, {
      ...data, result: { ...result, clicks: 8, log: null },
    });
    expect(data.rounds.added).toEqual([]);
    gate.resolve();
    const final = await second;
    expect(data.rounds.added.map(r => r.clicks)).toEqual([3, 8]);
    expect(final.latest?.round.clicks).toBe(8);
    expect(final.notice).toBeUndefined();
  });

  it("校验失败、写入失败不能被后续成功掩盖；主动关闭不报警", async () => {
    const data = input();
    const disabledSettings = settings({ preferences: { ...defaultSettings().preferences!, saveHistory: false } });
    const disabled = await queueRound(null, {
      ...data, settings: disabledSettings, session: { ...session, settings: disabledSettings },
    });
    expect(disabled.notice).toBeUndefined();
    const invalid = queueRound(null, { ...data, result: { ...result, clicks: -1 } });
    expect((await queueRound(invalid, data)).notice).toContain("校验");
    data.rounds.add = async () => { throw new Error("quota"); };
    const failed = await queueRound(null, data);
    expect(failed.notice).toContain("存储");
    expect(failed.latest?.round.clicks).toBe(3);
  });

  it("结算抛错不显示前一轮，也不阻塞后续轮次", async () => {
    const data = input();
    const first = queueRound(null, data);
    const failed = queueRound(first, {
      ...data, result: { ...result, get log(): never { throw new Error("bad log"); } },
    });
    expect((await failed).latest).toBeNull();
    expect((await failed).notice).toContain("结算");
    expect((await queueRound(failed, data)).latest?.saved).toBe(true);
  });
});

describe("persistRound", () => {
  it("写入成绩与行为日志，并把 logId 对齐到本局", async () => {
    const rounds = memoryRounds();
    const logs = memoryLogs();
    const persisted = await persistRound({ result, session, settings: session.settings,
      canvas: { w: 800, h: 600, dpr: 2 }, logs, rounds, log: createLogger(memorySink()) });

    expect(persisted.saved).toBe(true);
    expect(rounds.added).toHaveLength(1);
    expect(logs.puts).toEqual([persisted.round.id]);
    expect(persisted.round.logId).toBe(persisted.round.id);
    expect(persisted.round.runId).toBe("run-1");
    // 两个相同静止采样派生出指标，确认走 computeBehavior。
    expect(persisted.behavior?.samples).toBe(2);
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
    const off = settings({ preferences: { ...defaultSettings().preferences!, saveHistory: false } });
    const persisted = await persistRound({ result, session: { ...session, settings: off },
      settings: off,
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
