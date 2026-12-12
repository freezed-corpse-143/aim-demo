import { describe, expect, it } from "vitest";
import { filterRounds } from "../../src/app/history";
import { migrateRound } from "../../src/store/migrations";

const now = Date.parse("2026-12-12T12:00:00.000Z");
const row = (startedAt: string) => migrateRound({ id: startedAt, startedAt });

describe("history range", () => {
  it("includes the exact 7-day and 30-day boundaries using an injected clock", () => {
    const rounds = [
      row("2026-12-12T12:00:00.000Z"),
      row("2026-12-05T12:00:00.000Z"),
      row("2026-12-05T11:59:59.999Z"),
      row("2026-11-12T12:00:00.000Z"),
      row("2026-11-12T11:59:59.999Z"),
      row("2026-12-12T12:00:00.001Z"),
      row("not-a-date"),
    ];

    expect(filterRounds(rounds, "7d", now).map((round) => round.startedAt)).toEqual([
      "2026-12-12T12:00:00.000Z", "2026-12-05T12:00:00.000Z",
    ]);
    expect(filterRounds(rounds, "30d", now).map((round) => round.startedAt)).toEqual([
      "2026-12-12T12:00:00.000Z", "2026-12-05T12:00:00.000Z",
      "2026-12-05T11:59:59.999Z", "2026-11-12T12:00:00.000Z",
    ]);
    expect(filterRounds(rounds, "all", now)).toBe(rounds);
  });

  it("returns an empty range when no completed rounds fall inside it", () => {
    expect(filterRounds([row("2026-12-01T00:00:00.000Z")], "7d", now)).toEqual([]);
    expect(filterRounds([], "all", now)).toEqual([]);
  });
});
