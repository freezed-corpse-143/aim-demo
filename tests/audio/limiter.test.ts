import { describe, expect, it } from "vitest";
import { createVoiceLimiter } from "../../src/audio/limiter";

describe("createVoiceLimiter", () => {
  it("rejects retrigger inside the window and allows exactly at the boundary", () => {
    const limiter = createVoiceLimiter({ polyphony: 4, retriggerMs: 50 });
    expect(limiter.acquire(1000).ok).toBe(true);
    expect(limiter.acquire(1049)).toEqual({ ok: false, reason: "retrigger" });
    expect(limiter.acquire(1050).ok).toBe(true);
  });

  it("does not let rejected attempts reset the retrigger clock", () => {
    const limiter = createVoiceLimiter({ polyphony: 4, retriggerMs: 50 });
    limiter.acquire(0);
    limiter.acquire(40);
    expect(limiter.acquire(49)).toEqual({ ok: false, reason: "retrigger" });
    expect(limiter.acquire(50).ok).toBe(true);
  });

  it("reports full at polyphony and keeps active count capped", () => {
    const limiter = createVoiceLimiter({ polyphony: 2, retriggerMs: 0 });
    expect(limiter.acquire(0).ok).toBe(true);
    expect(limiter.acquire(1).ok).toBe(true);
    expect(limiter.acquire(2)).toEqual({ ok: false, reason: "full" });
    expect(limiter.acquire(3)).toEqual({ ok: false, reason: "full" });
    expect(limiter.active()).toBe(2);
  });

  it("frees a slot on release and assigns distinct ids", () => {
    const limiter = createVoiceLimiter({ polyphony: 2, retriggerMs: 0 });
    const first = limiter.acquire(0);
    const second = limiter.acquire(1);
    if (!first.ok || !second.ok) throw new Error("setup failed");

    limiter.release(second.id);
    expect(limiter.active()).toBe(1);
    const third = limiter.acquire(2);
    if (!third.ok) throw new Error("expected a free slot");
    expect(third.id).not.toBe(first.id);
    expect(third.id).not.toBe(second.id);
    expect(limiter.active()).toBe(2);
  });

  it("ignores release of unknown ids", () => {
    const limiter = createVoiceLimiter({ polyphony: 1, retriggerMs: 0 });
    const acquired = limiter.acquire(0);
    expect(acquired.ok).toBe(true);
    limiter.release("nope");
    expect(limiter.active()).toBe(1);
  });

  it("reset clears voices and the retrigger gate", () => {
    const limiter = createVoiceLimiter({ polyphony: 1, retriggerMs: 50 });
    limiter.acquire(0);
    limiter.reset();
    expect(limiter.active()).toBe(0);
    expect(limiter.acquire(0).ok).toBe(true);
  });
});
