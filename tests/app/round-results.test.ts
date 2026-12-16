import { describe, expect, it } from "vitest";
import {
  accumulateRunTotals,
  createRunTotals,
  summarizeRunTotals,
  RoundResultManager,
} from "../../src/app/round-results";
import { createLogger, memorySink } from "../../src/app/logger";
import { spawnerFromParams } from "../../src/app/round";
import type {
  LogStore,
  Round,
  RoundStore,
  SessionConfig,
  SessionResult,
} from "../../src/model/types";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

function session(runId: string): SessionConfig {
  const training = defaultTraining();
  const settings = defaultSettings();
  return {
    durationMs: 1000,
    runId,
    settings,
    countdownMs: 3000,
    canvas: { w: 800, h: 600 },
    params: training,
    spawner: spawnerFromParams(training, 1),
    seed: 1,
  };
}

function result(clicks = 0, misses = 0, rt: number | null = null): SessionResult {
  return {
    durationMs: 1000,
    hits: rt === null ? [] : [{ x: 0.5, y: 0.5, rt, targetId: "t1", targetSpecId: "t_standard", tMs: 100 }],
    clicks,
    seed: 1,
    targetsSeen: 0,
    misses,
    log: null,
  };
}

function memoryRounds(): RoundStore & { added: Round[] } {
  const added: Round[] = [];
  return {
    added,
    list: async () => [...added],
    add: async (round) => { await Promise.resolve(); added.unshift(round); },
    clear: async () => { await Promise.resolve(); added.length = 0; },
  };
}

function memoryLogs(): LogStore {
  return { put: async () => {}, get: async () => null, prune: async () => 0 };
}

function manager(over: { cap?: number; rounds?: RoundStore } = {}) {
  const rounds = over.rounds ?? memoryRounds();
  return new RoundResultManager({
    rounds,
    logs: () => memoryLogs(),
    log: createLogger(memorySink()),
    cap: over.cap,
    fallbackDpr: () => 2,
  });
}

describe("RoundResultManager", () => {
  it("按 run 串行提交，并把已保存轮次前插到缓存、按上限裁剪", async () => {
    const store = memoryRounds();
    const results = manager({ rounds: store, cap: 2 });
    results.commit({
      runId: "run-a",
      result: result(1, 0),
      session: session("run-a"),
      startedAt: "2026-12-16T00:00:00.000Z",
      isCurrent: () => true,
    });
    const second = results.commit({
      runId: "run-a",
      result: result(2, 1),
      session: session("run-a"),
      startedAt: "2026-12-16T00:00:01.000Z",
      isCurrent: () => true,
    });
    // 第二轮排在首轮之后；第一轮未完成前 store 不应收到第二轮。
    expect(store.added).toHaveLength(0);
    const final = await second;
    expect(final.latest?.round.clicks).toBe(2);
    expect(store.added.map((round) => round.clicks)).toEqual([2, 1]);
    await Promise.resolve();
    expect(results.rounds.map((round) => round.clicks)).toEqual([2, 1]);
    // 第三轮后缓存只保留最近 2 条。
    await results.commit({
      runId: "run-a",
      result: result(3, 0),
      session: session("run-a"),
      startedAt: "2026-12-16T00:00:02.000Z",
      isCurrent: () => true,
    });
    await Promise.resolve();
    expect(results.rounds.map((round) => round.clicks)).toEqual([3, 2]);
  });

  it("取消后迟到的保存只落盘，不污染当前历史缓存；refresh 再从存储对齐", async () => {
    const store = memoryRounds();
    const results = manager({ rounds: store });
    let current = true;
    const pending = results.commit({
      runId: "old-run",
      result: result(4, 0),
      session: session("old-run"),
      startedAt: "2026-12-16T00:00:00.000Z",
      isCurrent: () => current,
    });
    current = false;
    await pending;
    await Promise.resolve();
    expect(store.added).toHaveLength(1);
    expect(results.rounds).toHaveLength(0);
    await results.refresh();
    expect(results.rounds).toHaveLength(1);
  });

  it("累计汇总用总计数而不是平均各轮百分比", () => {
    const totals = createRunTotals();
    accumulateRunTotals(totals, result(1, 0, 100));
    accumulateRunTotals(totals, result(3, 1, 300));
    expect(totals).toEqual({ rounds: 2, hits: 2, clicks: 4, misses: 1, rtSum: 400, rtCount: 2 });
    expect(summarizeRunTotals(totals)).toEqual({
      rounds: 2,
      hits: 2,
      clicks: 4,
      misses: 1,
      accuracy: 2 / 5,
      rtAvg: 200,
    });
  });

  it("最终结果把提示与已有提示合并；单轮汇总保持 null", async () => {
    const results = manager();
    const totals = createRunTotals();
    accumulateRunTotals(totals, result(0, 0));
    expect(summarizeRunTotals(totals)).toBeNull();
    const first = await results.commit({
      runId: "run-b",
      result: { ...result(0, 0), clicks: -1 },
      session: session("run-b"),
      startedAt: "2026-12-16T00:00:00.000Z",
      isCurrent: () => true,
    });
    results.setFinal(totals, first, "训练画布不可用，连续训练已结束。");
    expect(results.lastRunSummary).toBeNull();
    expect(results.lastResult?.notice).toContain("校验");
    expect(results.lastResult?.notice).toContain("画布不可用");
  });
});
