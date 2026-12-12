import { describe, expect, it, vi } from "vitest";
import { createRouter, parseRoute } from "../../src/ui/router";

function harness(initial = "#/home") {
  let hash = initial;
  const listeners = new Set<() => void>();
  const writes: Array<{ hash: string; replace: boolean }> = [];
  const deps = {
    read: () => hash,
    write: (h: string, replace: boolean) => {
      writes.push({ hash: h, replace });
      hash = h;
      for (const l of listeners) l();
    },
    listen: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
  };
  return {
    deps,
    writes,
    listeners,
    setHash(next: string) {
      hash = next;
      for (const l of listeners) l();
    },
  };
}

describe("parseRoute", () => {
  it("accepts the documented hash forms", () => {
    expect(parseRoute("#/setup")).toBe("setup");
    expect(parseRoute("#setup")).toBe("setup");
    expect(parseRoute("/stats")).toBe("stats");
    expect(parseRoute("playing/")).toBe("playing");
    expect(parseRoute("#/calibration")).toBe("calibration");
  });

  it("treats the root hash as home but rejects unknown and empty input", () => {
    expect(parseRoute("")).toBeNull();
    expect(parseRoute("#/")).toBe("home");
    expect(parseRoute("#/nope")).toBeNull();
  });
});

describe("createRouter", () => {
  it("starts on the hash route and notifies once", () => {
    const h = harness("#/stats");
    const router = createRouter(h.deps);
    const seen = vi.fn();
    router.subscribe(seen);
    router.start();
    expect(router.current()).toBe("stats");
    expect(seen).toHaveBeenCalledTimes(1);
    expect(seen).toHaveBeenCalledWith("stats");
  });

  it("falls back for an unknown initial hash without rewriting the URL", () => {
    const h = harness("#/unknown");
    const router = createRouter(h.deps, "home");
    router.start();
    expect(router.current()).toBe("home");
    expect(h.writes).toEqual([]);
  });

  it("navigate writes the hash and emits exactly once", () => {
    const h = harness("#/home");
    const router = createRouter(h.deps);
    router.start();
    const seen = vi.fn();
    router.subscribe(seen);
    router.navigate("setup");
    expect(router.current()).toBe("setup");
    expect(h.writes).toEqual([{ hash: "#/setup", replace: false }]);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it("navigate keeps the replace flag", () => {
    const h = harness("#/home");
    const router = createRouter(h.deps);
    router.start();
    router.navigate("result", true);
    expect(h.writes.at(-1)).toEqual({ hash: "#/result", replace: true });
  });

  it("follows external hash changes after start", () => {
    const h = harness("#/home");
    const router = createRouter(h.deps);
    router.start();
    const seen = vi.fn();
    router.subscribe(seen);
    h.setHash("#/settings");
    expect(router.current()).toBe("settings");
    expect(seen).toHaveBeenCalledWith("settings");
  });

  it("returns from a completed round when the home link changes the hash to #/", () => {
    const h = harness("#/result");
    const router = createRouter(h.deps);
    router.start();
    h.setHash("#/");
    expect(router.current()).toBe("home");
  });

  it("ignores unknown external hashes", () => {
    const h = harness("#/home");
    const router = createRouter(h.deps);
    router.start();
    h.setHash("#/nope");
    expect(router.current()).toBe("home");
  });

  it("stop unsubscribes and clears listeners", () => {
    const h = harness("#/home");
    const router = createRouter(h.deps);
    const seen = vi.fn();
    router.subscribe(seen);
    router.start();
    seen.mockClear();
    router.stop();
    h.setHash("#/stats");
    expect(seen).not.toHaveBeenCalled();
    expect(h.listeners.size).toBe(0);
  });
});
