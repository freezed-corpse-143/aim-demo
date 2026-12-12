import type { Round, StatsRange } from "../model/types";

/** Rolling 24-hour windows ending at now; 'all' leaves the original list untouched. */
export function filterRounds(rounds: Round[], range: StatsRange, nowMs = Date.now()): Round[] {
  if (range === "all") return rounds;
  const since = nowMs - (range === "7d" ? 7 : 30) * 24 * 60 * 60 * 1000;
  return rounds.filter((round) => {
    const started = Date.parse(round.startedAt);
    return started >= since && started <= nowMs;
  });
}
