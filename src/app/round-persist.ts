import type {
  BehaviorStats,
  LogStore,
  Logger,
  Round,
  RoundStore,
  SessionConfig,
  SessionResult,
  Settings,
} from "../model/types";
import { computeBehavior } from "../model/behavior";
import { buildRound } from "./round";
import { encodeRoundLog } from "./log";
import { errorText } from "./logger";

export interface RoundPersistInput {
  result: SessionResult;
  session: SessionConfig;
  settings: Settings;
  canvas: { w: number; h: number; dpr: number };
  /** 真实开局时间；缺省时 buildRound 会取当前时刻（仅测试/旧调用）。 */
  startedAt?: string;
  logs: LogStore | null;
  rounds: RoundStore;
  log: Logger;
}

/** saved=false 的原因：用户主动关闭、校验失败或存储写入失败。 */
export type RoundSaveOutcome = "saved" | "user-disabled" | "validation-failed" | "write-failed";

export interface RoundPersist {
  round: Round;
  behavior: BehaviorStats | null;
  /** 是否真正写入历史；校验失败、写入失败或用户关闭保存时为 false。 */
  saved: boolean;
  outcome: RoundSaveOutcome;
}

/**
 * 结算落库：行为日志失败只降级（round.logId 置空），不能让成绩丢失；
 * 校验失败与关闭保存都不写盘，由调用方决定提示。
 */
export async function persistRound(input: RoundPersistInput): Promise<RoundPersist> {
  const built = buildRound({
    result: input.result,
    session: input.session,
    settings: input.settings,
    canvas: input.canvas,
    startedAt: input.startedAt,
  });
  const behavior = built.log ? computeBehavior(built.log) : null;
  const disabled = input.settings.preferences?.saveHistory === false;
  const wanted = built.issues.length === 0 && !disabled;
  let outcome: RoundSaveOutcome = built.issues.length > 0
    ? "validation-failed"
    : disabled ? "user-disabled" : "saved";
  let round = built.round;

  if (wanted) {
    if (input.logs && built.log) {
      try {
        await input.logs.put(round.id, encodeRoundLog(built.log));
        await input.logs.prune(50);
        round = { ...round, logId: round.id };
      } catch (error) {
        // 私隐模式/配额失败时不落日志，Round 仍可保存。
        input.log.warn("round.log_persist_failed", { roundId: round.id, error: errorText(error) });
        round = { ...round, logId: null };
      }
    }
    try {
      await input.rounds.add(round);
    } catch (error) {
      // 成绩写失败不打断结算：结果仍展示，由调用方告知未写入历史。
      outcome = "write-failed";
      input.log.error("round.save_failed", { roundId: round.id, error: errorText(error) });
    }
  }
  return { round, behavior, saved: outcome === "saved", outcome };
}
