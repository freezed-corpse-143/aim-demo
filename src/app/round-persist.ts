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
  logs: LogStore | null;
  rounds: RoundStore;
  log: Logger;
}

export interface RoundPersist {
  round: Round;
  behavior: BehaviorStats | null;
  /** 是否真正写入历史；校验失败或用户关闭保存时为 false。 */
  saved: boolean;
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
  });
  const behavior = built.log ? computeBehavior(built.log) : null;
  const wanted = built.issues.length === 0 && input.settings.preferences?.saveHistory !== false;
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
    await input.rounds.add(round);
  }
  return { round, behavior, saved: wanted };
}
