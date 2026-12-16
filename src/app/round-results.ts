import type {
  LogStore,
  Logger,
  Round,
  RoundStore,
  RunSummary,
  SessionConfig,
  SessionResult,
} from "../model/types";
import { ROUND_CAP } from "../store/local";
import { errorText } from "./logger";
import { queueRound, type RoundPersistInput, type RunResult } from "./round-persist";

export interface RunTotals {
  rounds: number;
  hits: number;
  clicks: number;
  misses: number;
  rtSum: number;
  rtCount: number;
}

export function createRunTotals(): RunTotals {
  return { rounds: 0, hits: 0, clicks: 0, misses: 0, rtSum: 0, rtCount: 0 };
}

/** 连续训练汇总只从总计数派生，不平均各轮百分比。 */
export function accumulateRunTotals(totals: RunTotals, result: SessionResult): void {
  totals.rounds += 1;
  totals.hits += result.hits.length;
  totals.clicks += result.clicks;
  totals.misses += result.misses;
  for (const hit of result.hits) {
    totals.rtSum += hit.rt;
    totals.rtCount += 1;
  }
}

export function summarizeRunTotals(totals: RunTotals): RunSummary | null {
  if (totals.rounds <= 1) return null;
  const attempts = totals.clicks + totals.misses;
  return {
    rounds: totals.rounds,
    hits: totals.hits,
    clicks: totals.clicks,
    misses: totals.misses,
    accuracy: attempts === 0 ? 0 : totals.hits / attempts,
    rtAvg: totals.rtCount > 0 ? totals.rtSum / totals.rtCount : null,
  };
}

export interface RoundCommitInput {
  runId: string;
  result: SessionResult;
  session: SessionConfig;
  startedAt: string;
  /** 只有当前运行/epoch 仍有效时才允许更新内存历史缓存；落库本身仍照常完成。 */
  isCurrent: () => boolean;
}

export interface RoundResultsDeps {
  rounds: RoundStore;
  logs: () => LogStore | null;
  log: Logger;
  cap?: number;
  fallbackDpr?: () => number;
}

/**
 * 每轮结算串行入队、历史缓存与最终结果/汇总的唯一所有者。
 * 取消后迟到的保存仍可完成落盘，但不会写入新一局的缓存顺序。
 */
export class RoundResultManager {
  private history: Round[] = [];
  private pending = new Map<string, Promise<RunResult>>();
  private finalResult: RunResult | null = null;
  private finalSummary: RunSummary | null = null;

  constructor(private readonly deps: RoundResultsDeps) {}

  get rounds(): Round[] {
    return this.history;
  }

  get lastResult(): RunResult | null {
    return this.finalResult;
  }

  get lastRunSummary(): RunSummary | null {
    return this.finalSummary;
  }

  async load(): Promise<Round[]> {
    this.history = await this.deps.rounds.list();
    return this.history;
  }

  async refresh(): Promise<Round[]> {
    const saved = await this.deps.rounds.list();
    this.history = saved;
    return saved;
  }

  clearFinal(includeSummary = true): void {
    this.finalResult = null;
    if (includeSummary) this.finalSummary = null;
  }

  private recordSaved(round: Round): void {
    this.history = [round, ...this.history.filter((item) => item.id !== round.id)].slice(0, this.deps.cap ?? ROUND_CAP);
  }

  commit(input: RoundCommitInput): Promise<RunResult> {
    const previous = this.pending.get(input.runId) ?? null;
    const dpr = input.session.dpr ?? this.deps.fallbackDpr?.() ?? 1;
    const roundInput: RoundPersistInput = {
      result: input.result,
      session: input.session,
      settings: input.session.settings,
      canvas: { ...input.session.canvas, dpr },
      startedAt: input.startedAt,
      logs: this.deps.logs(),
      rounds: this.deps.rounds,
      log: this.deps.log,
    };
    const next = queueRound(previous, roundInput);
    this.pending.set(input.runId, next);
    void next.then(({ latest }) => {
      if (!input.isCurrent() || !latest?.saved) return;
      this.recordSaved(latest.round);
    }).catch(() => {});
    return next;
  }

  async awaitPending(runId: string): Promise<RunResult | null> {
    const pending = this.pending.get(runId);
    if (!pending) return null;
    try {
      return await pending;
    } catch (error) {
      this.deps.log.error("round.persist_failed", { error: errorText(error) });
      return { latest: null, notice: "有轮次结算失败，未能生成该轮成绩。" };
    }
  }

  forgetPending(runId: string): void {
    this.pending.delete(runId);
  }

  setFinal(totals: RunTotals, result: RunResult | null, notice?: string): void {
    const summary = summarizeRunTotals(totals);
    this.finalSummary = summary;
    this.finalResult = notice
      ? { latest: result?.latest ?? null, notice: [result?.notice, notice].filter(Boolean).join(" ") }
      : result;
  }

}
