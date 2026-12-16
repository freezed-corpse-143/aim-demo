import { describe, expect, it } from "vitest";
import { createSession } from "../../src/app/session";
import { buildRound } from "../../src/app/round";
import { decodeRoundLog, encodeRoundLog } from "../../src/app/log";
import { beatStats } from "../../src/model/rhythm";
import {
  createScriptBeatCursor,
  scriptMaxSpawns,
  SCRIPT_MAX_TARGETS,
  SCRIPT_MIN_SPAWN_GAP_MS,
  validateScriptIntent,
} from "../../src/app/script-spawn";
import { openLuaSandbox, type LuaSandbox } from "../../src/game/lua/sandbox";
import { LUA_LIMITS, resolveLuaLimits } from "../../src/game/lua/protocol";
import { composePositionScript, POSITION_PARAM_DEFAULTS } from "../../src/game/lua/position";
import { defaultSettings } from "../../src/store/migrations";
import type {
  Clock,
  LuaContextInput,
  LuaNextResult,
  LuaScriptRunner,
  RoundParams,
  SessionConfig,
  SessionController,
  SessionDeps,
  SpawnerConfig,
  TargetSpec,
} from "../../src/model/types";

const STEP = 1000 / 120;
const WASM_PATH = decodeURIComponent(
  new URL("../../node_modules/wasmoon/dist/glue.wasm", import.meta.url).pathname,
).replace(/^\/([A-Za-z]:)/, "$1");

interface FakeClock {
  clock: Clock;
  readonly now: number;
  advance(ms: number): void;
  frame(): void;
}

function fakeClock(startMs = 0): FakeClock {
  let now = startMs;
  let seq = 0;
  const pending = new Map<number, (tMs: number) => void>();
  const clock: Clock = {
    now: () => now,
    requestFrame(cb) {
      const h = ++seq;
      pending.set(h, cb);
      return h;
    },
    cancelFrame(h) {
      pending.delete(h);
    },
  };
  return {
    clock,
    get now() {
      return now;
    },
    advance(ms: number) {
      now += ms;
    },
    frame() {
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(now);
    },
  };
}

function pump(fc: FakeClock, ms: number): void {
  const frames = Math.ceil(ms / STEP - 1e-9);
  for (let i = 0; i < frames; i++) {
    fc.advance(STEP);
    fc.frame();
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function startPlaying(
  fc: FakeClock,
  session: SessionController,
  countdownMs = 0,
): Promise<void> {
  session.start();
  if (countdownMs <= 0) {
    fc.frame();
  } else {
    fc.frame();
    for (let i = 0; i < 4000 && session.snapshot().state !== "playing"; i++) pump(fc, STEP);
  }
  await flushMicrotasks();
}

function spec(over: Partial<TargetSpec> = {}): TargetSpec {
  return {
    id: "a",
    name: "A",
    weight: 1,
    radiusPx: 20,
    lifetimeMs: null,
    countsAsMiss: false,
    armedMs: 0,
    motion: { kind: "static" },
    hitsRequired: 1,
    scoreWeight: 1,
    visualId: null,
    spawnFxId: null,
    hitFxId: null,
    hitSoundPackId: null,
    ...over,
  };
}

function spawner(over: Partial<SpawnerConfig> = {}): SpawnerConfig {
  const base: SpawnerConfig = {
    schemaVersion: 1,
    id: "s1",
    name: "S1",
    timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
    lifetime: { ms: null, countsAsMiss: false },
    placement: {
      strategy: "uniform",
      region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 },
      minDistancePx: 0,
    },
    size: { radiusPx: 20 },
    targetPick: "weighted",
    targets: [spec()],
    seed: 1,
  };
  return { ...base, ...over };
}

const params: RoundParams = {
  durationSec: 60,
  radiusPx: 20,
  areaW: 0.4,
  areaH: 0.4,
  refreshDelayMs: 0,
  preset: "custom",
};

function makeConfig(over: Partial<SessionConfig> = {}): SessionConfig {
  return {
    durationMs: 1000,
    runId: "run-script",
    settings: defaultSettings(),
    countdownMs: 0,
    canvas: { w: 800, h: 600 },
    params,
    spawner: spawner(),
    seed: 7,
    ...over,
  };
}

function setup(over: Partial<SessionConfig> = {}, deps: Partial<SessionDeps> = {}) {
  const fc = fakeClock();
  const config = makeConfig(over);
  const session = createSession({ clock: fc.clock, rng: () => 0.5, ...deps }, config);
  return { fc, session, config };
}

function spawnResult(
  runner: LuaScriptRunner,
  seq: number,
  atMs: number,
  x: number,
  y: number,
): LuaNextResult {
  return { kind: "spawn", runId: runner.runId, seq, intent: { atMs, x, y } };
}

function waitResult(runner: LuaScriptRunner, seq: number): LuaNextResult {
  return { kind: "wait", runId: runner.runId, seq };
}

function errorResult(
  runner: LuaScriptRunner,
  seq: number,
  code: "runtime" | "budget" | "timeout" | "worker-error",
  message: string,
): LuaNextResult {
  return { kind: "error", runId: runner.runId, seq, error: { code, message } };
}

class FakeRunner implements LuaScriptRunner {
  readonly runId: string;
  readonly scriptId = "fake.lua";
  readonly scriptHash = "a".repeat(64);
  calls: LuaContextInput[] = [];
  disposed = 0;
  seq = 0;
  handler: (ctx: LuaContextInput, seq: number) => LuaNextResult | Promise<LuaNextResult>;

  constructor(
    handler: (ctx: LuaContextInput, seq: number) => LuaNextResult | Promise<LuaNextResult>,
    runId = "run-script",
  ) {
    this.handler = handler;
    this.runId = runId;
  }

  next(ctx: LuaContextInput): Promise<LuaNextResult> {
    this.calls.push(ctx);
    this.seq++;
    try {
      return Promise.resolve(this.handler(ctx, this.seq));
    } catch (error) {
      return Promise.reject(error);
    }
  }

  dispose(): void {
    this.disposed++;
  }
}

class PendingNext {
  readonly deferred = Promise.withResolvers<LuaNextResult>();
  readonly promise = this.deferred.promise;
  resolve(value: LuaNextResult): void {
    this.deferred.resolve(value);
  }
}

describe("script-spawn helpers", () => {
  it("拍点游标排序过滤、消费未来拍、重置", () => {
    const cursor = createScriptBeatCursor([300, Number.NaN, -5, 100, 200]);
    expect(cursor.next()).toBe(100);
    expect(cursor.advance(0)).toBe(false);
    expect(cursor.advance(100)).toBe(true);
    expect(cursor.next()).toBe(200);
    expect(cursor.advance(150)).toBe(false);
    expect(cursor.next()).toBe(200);
    expect(cursor.advance(300)).toBe(true);
    expect(cursor.next()).toBeNull();
    expect(cursor.advance(10000)).toBe(false);
    cursor.reset();
    expect(cursor.next()).toBe(100);
    expect(createScriptBeatCursor(undefined).next()).toBeNull();
  });

  it("生成意图边界校验与单轮数量上限", () => {
    expect(validateScriptIntent({ atMs: 0, x: 0, y: 0 })).toBeNull();
    expect(validateScriptIntent({ atMs: 900_000, x: 1, y: 1 })).toBeNull();
    for (const bad of [
      null,
      [],
      {},
      { atMs: Number.NaN, x: 0.5, y: 0.5 },
      { atMs: Number.POSITIVE_INFINITY, x: 0.5, y: 0.5 },
      { atMs: -1, x: 0.5, y: 0.5 },
      { atMs: 900_001, x: 0.5, y: 0.5 },
      { atMs: 10, x: 1.01, y: 0.5 },
      { atMs: 10, x: 0.5, y: -0.01 },
      { atMs: 10, x: "0.5", y: 0.5 },
    ]) {
      expect(validateScriptIntent(bad)?.code, JSON.stringify(bad)).toBe("invalid-output");
    }
    expect(scriptMaxSpawns(1000)).toBeLessThanOrEqual(130);
    expect(scriptMaxSpawns(1000)).toBeGreaterThanOrEqual(100);
    expect(scriptMaxSpawns(900_000)).toBe(112_502);
    expect(scriptMaxSpawns(Number.POSITIVE_INFINITY)).toBe(120_000);
    expect(SCRIPT_MIN_SPAWN_GAP_MS).toBe(16);
    expect(SCRIPT_MAX_TARGETS).toBe(LUA_LIMITS.maxTargets);
  });
});

describe("会话脚本调度：正常路径", () => {
  it("多命中渲染帧只保留最近 8 个命中动效并按时间升序（不扫描全量命中）", async () => {
    const { fc, session } = setup({ durationMs: 1000 });
    session.start();
    fc.frame();
    for (let i = 0; i < 25; i++) {
      const frame = session.snapshot().frame;
      expect(frame.targets.length, `iteration ${i} elapsed=${session.snapshot().elapsedMs}`).toBeGreaterThan(0);
      const target = frame.targets[0]!;
      session.moveBy(target.x - frame.crosshair.x, target.y - frame.crosshair.y);
      expect(session.click()).toBe(true);
      pump(fc, 20);
    }
    const frame = session.snapshot().frame;
    expect(frame.hud.hits).toBe(25);
    expect(frame.impacts).toHaveLength(8);
    expect(frame.impacts.map((impact) => impact.targetId)).toEqual([
      "t18", "t19", "t20", "t21", "t22", "t23", "t24", "t25",
    ]);
    const times = frame.impacts.map((impact) => impact.tMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    session.dispose();
  });

  it("开局请求 ctx 快照；未来计划到点生成后请求下一次；nil 不轮询；命中再请求", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      if (seq === 1) {
        expect(ctx.timeMs).toBe(0);
        expect(ctx.remainingMs).toBe(1000);
        expect(ctx.nextBeatMs).toBeNull();
        expect(ctx.width).toBe(800);
        expect(ctx.height).toBe(600);
        expect(ctx.crosshair).toEqual({ x: 0.5, y: 0.5 });
        expect(ctx.targets).toEqual([]);
        expect(ctx.lastSpawn).toBeNull();
        expect(ctx.lastHit).toBeNull();
        expect(ctx.stats).toEqual({ clicks: 0, hits: 0, misses: 0 });
        return spawnResult(runner, seq, 50, 0.25, 0.5);
      }
      if (seq === 2) {
        expect(ctx.targets).toHaveLength(1);
        expect(ctx.targets[0]).toMatchObject({ id: "t1", x: 0.25, y: 0.5, radiusPx: 20 });
        expect(ctx.lastSpawn?.x).toBeCloseTo(0.25, 9);
        expect(ctx.lastSpawn?.y).toBeCloseTo(0.5, 9);
        expect(ctx.lastSpawn?.atMs).toBeCloseTo(ctx.timeMs, 9);
        expect(ctx.stats).toEqual({ clicks: 0, hits: 0, misses: 0 });
        return waitResult(runner, seq);
      }
      if (seq === 3) {
        expect(ctx.stats).toEqual({ clicks: 1, hits: 1, misses: 0 });
        expect(ctx.targets).toEqual([]);
        expect(ctx.lastHit).toMatchObject({ x: 0.25, y: 0.5 });
        expect(ctx.lastHit?.rtMs).toBeGreaterThan(0);
        return waitResult(runner, seq);
      }
      return waitResult(runner, seq);
    });
    const { fc, session } = setup({ durationMs: 1000 }, { script: runner });
    await startPlaying(fc, session);
    expect(runner.calls).toHaveLength(1);
    expect(session.snapshot().frame.targets).toHaveLength(0);

    pump(fc, 25);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(0);
    pump(fc, 40);
    await flushMicrotasks();
    const targets = session.snapshot().frame.targets;
    expect(targets).toHaveLength(1);
    expect(targets[0]!.x).toBeCloseTo(200, 6);
    expect(targets[0]!.y).toBeCloseTo(300, 6);
    expect(targets[0]!.bornAtMs).toBeGreaterThanOrEqual(50);
    expect(runner.calls).toHaveLength(2);

    pump(fc, 200);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(2);

    const crosshair = session.snapshot().frame.crosshair;
    session.moveBy(targets[0]!.x - crosshair.x, targets[0]!.y - crosshair.y);
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(3);
    expect(session.snapshot().frame.targets).toHaveLength(0);

    pump(fc, 800);
    await flushMicrotasks();
    expect(session.snapshot().state).toBe("result");
    expect(runner.disposed).toBe(1);
    const result = session.snapshot().result!;
    expect(result.clicks).toBe(1);
    expect(result.hits).toHaveLength(1);
    expect(result.targetsSeen).toBe(1);
  });

  it("有 pending 计划时命中/到期/拍点不推进脚本；拍点消费后唤醒 nil 等待", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      if (seq === 1) {
        expect(ctx.nextBeatMs).toBe(100);
        return spawnResult(runner, seq, 150, 0.5, 0.5);
      }
      if (seq === 2) {
        // 计划 150 消费时，拍点 100 已消费，下一拍 200 仍未消费
        expect(ctx.timeMs).toBeGreaterThanOrEqual(150);
        expect(ctx.nextBeatMs).toBe(200);
        return waitResult(runner, seq);
      }
      if (seq === 3) {
        expect(ctx.timeMs).toBeGreaterThanOrEqual(200);
        expect(ctx.nextBeatMs).toBe(300);
        return waitResult(runner, seq);
      }
      if (seq === 4) {
        expect(ctx.timeMs).toBeGreaterThanOrEqual(300);
        expect(ctx.nextBeatMs).toBeNull();
        return waitResult(runner, seq);
      }
      return waitResult(runner, seq);
    });
    const { fc, session } = setup(
      { durationMs: 1000, scriptBeats: [100, 200, 300] },
      { script: runner },
    );
    await startPlaying(fc, session);
    expect(runner.calls).toHaveLength(1);
    // 计划未来，拍点 100 到来时不重复请求（pending 阻挡）
    pump(fc, 105);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(1);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    // 计划 150 到点生成并请求下一次（seq 2）
    pump(fc, 60);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(1);
    expect(runner.calls).toHaveLength(2);
    // wait 后、下一拍之前不轮询
    pump(fc, 10);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(2);
    // 拍点 200 消费 -> 唤醒一次
    pump(fc, 15);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(3);
    // 拍点 300 消费 -> 唤醒一次
    pump(fc, 80);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(3);
    pump(fc, 20);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(4);
    pump(fc, 500);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(4);
    session.dispose();
    expect(runner.disposed).toBe(1);
  });

  it("目标自然到期触发脚本请求，ctx 的 stats.misses 与存活靶更新", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      if (seq === 1) {
        expect(ctx.targets).toEqual([]);
        return spawnResult(runner, seq, 40, 0.5, 0.5);
      }
      if (seq === 2) {
        expect(ctx.targets).toHaveLength(1);
        expect(ctx.stats).toEqual({ clicks: 0, hits: 0, misses: 0 });
        return waitResult(runner, seq);
      }
      if (seq === 3) {
        expect(ctx.targets).toEqual([]);
        expect(ctx.stats.misses).toBe(1);
        expect(ctx.lastHit).toBeNull();
        return spawnResult(runner, seq, ctx.timeMs + 40, 0.25, 0.25);
      }
      return waitResult(runner, seq);
    });
    const { fc, session } = setup(
      {
        durationMs: 1000,
        spawner: spawner({ targets: [spec({ lifetimeMs: 80, countsAsMiss: true })] }),
      },
      { script: runner },
    );
    await startPlaying(fc, session);
    pump(fc, 55);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(1);
    expect(runner.calls).toHaveLength(2);
    // 到期约 born(≈40) + 80 = 120
    pump(fc, 100);
    await flushMicrotasks();
    expect(runner.calls.length).toBeGreaterThanOrEqual(3);
    expect(session.snapshot().frame.hud.clicks).toBe(0);
    pump(fc, 20);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets.length).toBeGreaterThanOrEqual(1);
    expect(session.snapshot().frame.targets[0]!.x).toBeCloseTo(200, 6);
    expect(session.snapshot().frame.targets[0]!.y).toBeCloseTo(150, 6);
    session.dispose();
  });

  it("脚本控制生成数量：超过 maxAlive 时替换最旧目标并记录数量替换漏球", async () => {
    let runner!: FakeRunner;
    const times = [50, 100, 150];
    runner = new FakeRunner((_ctx, seq) => {
      if (seq <= 3) return spawnResult(runner, seq, times[seq - 1]!, 0.2 + seq * 0.1, 0.5);
      return waitResult(runner, seq);
    });
    const { fc, session } = setup(
      {
        durationMs: 500,
        logSampleHz: 60,
        spawner: spawner({
          timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 2 },
          placement: { strategy: "uniform", region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, minDistancePx: 0 },
        }),
      },
      { script: runner },
    );
    await startPlaying(fc, session);
    for (const step of [65, 50, 50]) {
      pump(fc, step);
      await flushMicrotasks();
    }
    const frame = session.snapshot().frame;
    expect(frame.targets).toHaveLength(2);
    expect(frame.targets.map((t) => t.id)).toEqual(["t2", "t3"]);
    expect(frame.hud.clicks).toBe(0);
    pump(fc, 400);
    await flushMicrotasks();
    const log = session.snapshot().result!.log!;
    expect(log.targets.map((row) => row.endReason)).toEqual([3, 4, 4]);
    expect(log.targets[0]!.targetId).toBe(1);
    expect(session.snapshot().result!.misses).toBe(1);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("脚本音乐跟拍：请求的 nextBeatMs 带入 beatMs，命中得到 beatOffsetMs 与真实合拍统计", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      if (seq === 1) {
        expect(ctx.nextBeatMs).toBe(1000);
        return spawnResult(runner, seq, 720, 0.5, 0.5);
      }
      return waitResult(runner, seq);
    });
    const { fc, session, config } = setup(
      {
        durationMs: 2000,
        logSampleHz: 60,
        scriptBeats: [1000],
        scriptParams: { leadMs: 280 },
        rhythm: { trackId: "track", displayName: "测试曲", analyzerVersion: "v1" },
      },
      { script: runner },
    );
    await startPlaying(fc, session);
    pump(fc, 1000);
    await flushMicrotasks();
    const target = session.snapshot().frame.targets[0]!;
    expect(target).toBeDefined();
    expect(target.x).toBeCloseTo(400, 6);
    expect(target.y).toBeCloseTo(300, 6);
    const elapsedAtHit = session.snapshot().elapsedMs;
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    pump(fc, 1100);
    await flushMicrotasks();
    const result = session.snapshot().result!;
    expect(result.hits).toHaveLength(1);
    const expectedOffset = Math.round(elapsedAtHit - 1000);
    expect(result.hits[0]!.beatOffsetMs).toBe(expectedOffset);
    expect(Math.abs(expectedOffset)).toBeLessThanOrEqual(10);
    const built = buildRound({
      result,
      session: config,
      settings: defaultSettings(),
      canvas: { w: 800, h: 600, dpr: 1 },
    });
    const stats = beatStats(built.round);
    expect(stats).not.toBeNull();
    expect(stats?.shown).toBe(1);
    expect(stats?.onBeat).toBe(1);
    expect(stats?.ratio).toBe(1);
    expect(stats?.biasMedianMs).toBe(expectedOffset);
  });

  it("普通背景音乐下的位置脚本：即使带 rhythm/scriptBeats 且无 leadMs 也不写 beatOffsetMs", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      expect(ctx.nextBeatMs).toBe(300);
      if (seq === 1) return spawnResult(runner, seq, 100, 0.5, 0.5);
      return waitResult(runner, seq);
    });
    const { fc, session, config } = setup(
      {
        durationMs: 500,
        logSampleHz: 60,
        scriptBeats: [300],
        scriptParams: { delayMs: 0 },
        rhythm: { trackId: "track", displayName: "测试曲", analyzerVersion: "v1" },
      },
      { script: runner },
    );
    await startPlaying(fc, session);
    pump(fc, 150);
    await flushMicrotasks();
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    pump(fc, 500);
    await flushMicrotasks();
    const result = session.snapshot().result!;
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]!.beatOffsetMs).toBeUndefined();
    const built = buildRound({
      result,
      session: config,
      settings: defaultSettings(),
      canvas: { w: 800, h: 600, dpr: 1 },
    });
    const stats = beatStats(built.round);
    expect(stats?.onBeat).toBe(0);
    expect(stats?.biasMedianMs).toBeNull();
  });

  it("sticky 存活达到 64 上限时抑制后续生成且上下文不超限，命中释放槽位后继续", async () => {
    let runner!: FakeRunner;
    const ctxCounts: number[] = [];
    const errors: string[] = [];
    runner = new FakeRunner((ctx, seq) => {
      ctxCounts.push(ctx.targets.length);
      expect(ctx.targets.length).toBeLessThan(SCRIPT_MAX_TARGETS);
      return spawnResult(
        runner,
        seq,
        ctx.timeMs + 16,
        ((seq - 1) % 8) * 0.1 + 0.15,
        (Math.floor((seq - 1) / 8) % 8) * 0.1 + 0.15,
      );
    });
    const { fc, session } = setup(
      {
        durationMs: 20_000,
        logSampleHz: 60,
        scriptParams: { leadMs: 0 },
        spawner: spawner({
          timing: {
            mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 64,
            lifetime: { mode: "sticky" },
          },
          placement: { strategy: "uniform", region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, minDistancePx: 0 },
          targets: [spec({ lifetimeMs: 500, countsAsMiss: true })],
        }),
      },
      { script: runner, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(fc, session);
    // 每步约 8.33ms；计划 +16ms 在未来，先 flush 微任务再继续推进，不跨越计划时刻。
    for (let i = 0; i < 150; i++) {
      pump(fc, 5);
      await flushMicrotasks();
    }
    expect(runner.calls.length).toBe(64);
    expect(ctxCounts).toHaveLength(64);
    expect(Math.max(...ctxCounts)).toBeLessThan(64);
    expect(session.snapshot().frame.targets).toHaveLength(64);
    expect(errors).toEqual([]);
    pump(fc, 100);
    await flushMicrotasks();
    expect(runner.calls.length).toBe(64);
    expect(session.snapshot().frame.targets).toHaveLength(64);

    const first = session.snapshot().frame.targets[0]!;
    const crosshair = session.snapshot().frame.crosshair;
    session.moveBy(first.x - crosshair.x, first.y - crosshair.y);
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    expect(runner.calls.length).toBe(65);
    expect(session.snapshot().frame.targets).toHaveLength(63);
    pump(fc, 5);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(63);
    pump(fc, 5);
    await flushMicrotasks();
    expect(runner.calls.length).toBe(65);
    const alive = session.snapshot().frame.targets;
    expect(alive).toHaveLength(64);
    expect(alive.some((target) => target.id === first.id)).toBe(false);
    expect(alive.at(-1)!.id).toBe("t65");

    pump(fc, 20_000);
    await flushMicrotasks();
    const result = session.snapshot().result!;
    expect(result.targetsSeen).toBe(65);
    expect(result.log!.events.some((event) => event.type === "spawnerError")).toBe(false);
    expect(result.log!.targets.filter((row) => row.endReason === 3)).toHaveLength(0);
    expect(errors).toEqual([]);
  });

  it("time 存活达到 64 上限时抑制生成，到期释放槽位后继续且始终不越界", async () => {
    let runner!: FakeRunner;
    const ctxCounts: number[] = [];
    const errors: string[] = [];
    runner = new FakeRunner((ctx, seq) => {
      ctxCounts.push(ctx.targets.length);
      expect(ctx.targets.length).toBeLessThan(64);
      return spawnResult(
        runner,
        seq,
        ctx.timeMs + 16,
        ((seq - 1) % 8) * 0.1 + 0.15,
        (Math.floor((seq - 1) / 8) % 8) * 0.1 + 0.15,
      );
    });
    const { fc, session } = setup(
      {
        durationMs: 6000,
        logSampleHz: 60,
        scriptParams: { leadMs: 0 },
        spawner: spawner({
          timing: {
            mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 64,
            lifetime: { mode: "time", ms: 1500 },
          },
          placement: { strategy: "uniform", region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, minDistancePx: 0 },
          targets: [spec({ lifetimeMs: 1500, countsAsMiss: true })],
        }),
      },
      { script: runner, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(fc, session);
    for (let i = 0; i < 150; i++) {
      pump(fc, 5);
      await flushMicrotasks();
    }
    expect(errors).toEqual([]);
    expect(runner.calls.length).toBe(64);
    expect(session.snapshot().frame.targets).toHaveLength(64);
    for (let i = 0; i < 100; i++) {
      pump(fc, 5);
      await flushMicrotasks();
    }
    expect(session.snapshot().frame.targets.length).toBeLessThanOrEqual(64);
    expect(runner.calls.length).toBeGreaterThan(64);
    expect(errors).toEqual([]);
    pump(fc, 6000);
    await flushMicrotasks();
    const result = session.snapshot().result!;
    const reasons = result.log!.targets.map((row) => row.endReason);
    expect(reasons).toContain(2);
    expect(reasons).not.toContain(3);
    expect(result.log!.events.some((event) => event.type === "spawnerError")).toBe(false);
    expect(Math.max(...ctxCounts)).toBeLessThanOrEqual(64);
    expect(errors).toEqual([]);
  });

  it("脚本音乐存活策略：sticky 不驱逐/不到期，count 满额替换，time 到期计漏球", async () => {
    for (const mode of ["sticky", "count", "time"] as const) {
      let runner!: FakeRunner;
      const times = [50, 120, 190];
      runner = new FakeRunner((_ctx, seq) => {
        if (seq <= 3) return spawnResult(runner, seq, times[seq - 1]!, 0.2 + seq * 0.1, 0.5);
        return waitResult(runner, seq);
      });
      const { fc, session } = setup(
        {
          durationMs: 1000,
          logSampleHz: 60,
          scriptParams: { leadMs: 0 },
          rhythm: { trackId: "track", displayName: "测试曲", analyzerVersion: "v1" },
          spawner: spawner({
            timing: {
              mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 2,
              lifetime: { mode, ms: 100, limit: 2 },
            },
            targets: [spec({ lifetimeMs: 100, countsAsMiss: true })],
          }),
        },
        { script: runner },
      );
      await startPlaying(fc, session);
      for (const step of [55, 70, 70]) {
        pump(fc, step);
        await flushMicrotasks();
      }
      const afterSpawns = session.snapshot().frame.targets.map((target) => target.id);
      expect(afterSpawns, mode).toEqual(mode === "sticky" ? ["t1", "t2", "t3"] : ["t2", "t3"]);
      pump(fc, 150);
      await flushMicrotasks();
      const afterWait = session.snapshot().frame.targets.map((target) => target.id);
      expect(afterWait, mode).toEqual(mode === "sticky" ? ["t1", "t2", "t3"] : mode === "count" ? ["t2", "t3"] : []);
      pump(fc, 1000);
      await flushMicrotasks();
      const result = session.snapshot().result!;
      expect(result.misses, mode).toBe(mode === "sticky" ? 0 : mode === "count" ? 1 : 3);
      const log = result.log!;
      expect(log.targets.map((row) => row.endReason), mode).toEqual(
        mode === "sticky" ? [4, 4, 4] : mode === "count" ? [3, 4, 4] : [2, 2, 2],
      );
      expect(() => decodeRoundLog(encodeRoundLog(log)), mode).not.toThrow();
    }
  });

  it("暂停冻结时间与到点计划；暂停期间返回的响应在恢复后才生效", async () => {
    const pending = new PendingNext();
    let runner!: FakeRunner;
    runner = new FakeRunner((ctx, seq) => {
      if (seq === 1) return pending.promise;
      if (seq === 2) {
        expect(ctx.timeMs).toBeGreaterThan(0);
        return waitResult(runner, seq);
      }
      return waitResult(runner, seq);
    });
    const { fc, session } = setup({ durationMs: 2000 }, { script: runner });
    await startPlaying(fc, session);
    pump(fc, 100);
    session.pause();
    const pausedElapsed = session.snapshot().elapsedMs;
    const plan = spawnResult(runner, 1, pausedElapsed + 50, 0.25, 0.75);
    pending.resolve(plan);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(1);
    pump(fc, 300);
    expect(session.snapshot().elapsedMs).toBe(pausedElapsed);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    session.resume();
    pump(fc, 60);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(1);
    expect(session.snapshot().frame.targets[0]!.x).toBeCloseTo(200, 6);
    expect(session.snapshot().frame.targets[0]!.y).toBeCloseTo(450, 6);
    expect(runner.calls).toHaveLength(2);
    session.dispose();
  });
});

describe("会话脚本调度：过期响应、边界与回退", () => {
  it("过去的计划不补发；空场 afterHit 做有界立即重试，等待答案后停止", async () => {
    const pending = new PendingNext();
    let runner!: FakeRunner;
    runner = new FakeRunner((_ctx, seq) => {
      if (seq === 1) return pending.promise;
      return waitResult(runner, seq);
    });
    const { fc, session } = setup({ durationMs: 1000 }, { script: runner });
    await startPlaying(fc, session);
    pump(fc, 200);
    await flushMicrotasks();
    pending.resolve(spawnResult(runner, 1, 100, 0.25, 0.25));
    await flushMicrotasks();
    // 空场且无拍点：立即有界重试一次，第二次返回 wait 后不再轮询
    expect(runner.calls).toHaveLength(2);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    pump(fc, 100);
    await flushMicrotasks();
    expect(runner.calls).toHaveLength(2);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    // 旧计划没有被补发成过去/迟到目标
    expect(session.snapshot().result).toBeNull();
    session.dispose();
  });

  it("空场 afterHit 持续收到迟到计划：有界重试后记 spawnerError 并回退均匀生成", async () => {
    const errors: string[] = [];
    let runner!: FakeRunner;
    const first = Promise.withResolvers<LuaNextResult>();
    runner = new FakeRunner((_ctx, seq) => {
      if (seq === 1) return first.promise;
      return spawnResult(runner, seq, 50, 0.3, 0.3);
    });
    const { fc, session } = setup(
      { durationMs: 1000, logSampleHz: 60 },
      { script: runner, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(fc, session);
    pump(fc, 200);
    await flushMicrotasks();
    first.resolve(spawnResult(runner, 1, 100, 0.25, 0.25));
    await flushMicrotasks();
    // 1 次初始 + 2 次有界重试 = 3 次脚本调用，全部迟到后回退
    expect(runner.calls).toHaveLength(3);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("持续迟到");
    expect(runner.disposed).toBe(1);
    expect(session.snapshot().frame.targets).toHaveLength(1);
    const target = session.snapshot().frame.targets[0]!;
    expect(target.x).toBeGreaterThanOrEqual(240);
    expect(target.x).toBeLessThanOrEqual(560);
    pump(fc, 1100);
    await flushMicrotasks();
    const log = session.snapshot().result!.log!;
    expect(log.events.some((event) => event.type === "spawnerError")).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("重复或过期 runId 的响应被丢弃；重开后旧响应不污染新局", async () => {
    const pending = new PendingNext();
    let runner!: FakeRunner;
    runner = new FakeRunner((_ctx, seq) => {
      if (seq === 1) return pending.promise;
      return waitResult(runner, seq);
    });
    const { fc, session } = setup({ durationMs: 1000 }, { script: runner });
    await startPlaying(fc, session);
    pending.resolve({ kind: "spawn", runId: "other-run", seq: 1, intent: { atMs: 100, x: 0.25, y: 0.25 } });
    await flushMicrotasks();
    pump(fc, 120);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(0);
    expect(runner.calls).toHaveLength(1);

    // 新局前在途请求：restart 丢弃并释放旧 runner，回退均匀生成
    const pending2 = new PendingNext();
    const errors: string[] = [];
    let runner2!: FakeRunner;
    runner2 = new FakeRunner((ctx, seq) => {
      if (seq === 1) return pending2.promise;
      return waitResult(runner2, seq);
    });
    const second = setup(
      { durationMs: 1000, logSampleHz: 60 },
      { script: runner2, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(second.fc, second.session);
    second.session.restart();
    await flushMicrotasks();
    expect(runner2.disposed).toBe(1);
    expect(pending2.promise).toBeDefined();
    pending2.resolve(spawnResult(runner2, 1, 50, 0.1, 0.1));
    await flushMicrotasks();
    expect(second.session.snapshot().frame.targets).toHaveLength(1);
    const fallbackTarget = second.session.snapshot().frame.targets[0]!;
    expect(fallbackTarget.x).toBeGreaterThanOrEqual(240);
    expect(fallbackTarget.x).toBeLessThanOrEqual(560);
    expect(fallbackTarget.y).toBeGreaterThanOrEqual(180);
    expect(fallbackTarget.y).toBeLessThanOrEqual(420);
    expect(errors).toEqual(["脚本重开需要重新加载，已退回内置均匀生成"]);
    pump(second.fc, 1100);
    await flushMicrotasks();
    const restartedLog = second.session.snapshot().result!.log!;
    expect(restartedLog.events.some((event) =>
      event.type === "spawnerError" && String(event.meta?.message ?? "").includes("重开"))).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(restartedLog))).not.toThrow();
    second.session.dispose();
  });

  it("初始化失败：立即回调、日志记 spawnerError、退回内置均匀生成且命中后正常补位", async () => {
    const errors: string[] = [];
    const { fc, session } = setup(
      { durationMs: 1000, logSampleHz: 60, scriptId: "bad.lua", scriptHash: "b".repeat(64) },
      { scriptError: "syntax error near <eof>", onScriptError: (message) => errors.push(message) },
    );
    expect(errors).toEqual(["syntax error near <eof>"]);
    await startPlaying(fc, session);
    expect(session.snapshot().state).toBe("playing");
    expect(session.snapshot().frame.targets).toHaveLength(1);
    const first = session.snapshot().frame.targets[0]!;
    expect(first.x).toBeGreaterThanOrEqual(240);
    expect(first.x).toBeLessThanOrEqual(560);
    expect(first.y).toBeGreaterThanOrEqual(180);
    expect(first.y).toBeLessThanOrEqual(420);
    // 命中后按 afterHit 补位
    const crosshair = session.snapshot().frame.crosshair;
    session.moveBy(first.x - crosshair.x, first.y - crosshair.y);
    expect(session.click()).toBe(true);
    pump(fc, STEP * 2);
    await flushMicrotasks();
    const next = session.snapshot().frame.targets[0]!;
    expect(next.id).not.toBe(first.id);
    pump(fc, 1100);
    await flushMicrotasks();
    const result = session.snapshot().result!;
    expect(result.hits).toHaveLength(1);
    const log = result.log!;
    expect(log.scriptId).toBe("bad.lua");
    expect(log.scriptHash).toBe("b".repeat(64));
    const spawnerErrors = log.events.filter((event) => event.type === "spawnerError");
    expect(spawnerErrors).toHaveLength(1);
    expect(spawnerErrors[0]?.meta?.message).toBe("syntax error near <eof>");
    expect(log.events.some((event) => event.type === "spawn")).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("运行期错误/非法输出/超频/最小间距均记 spawnerError、释放 Worker 并回退均匀生成", async () => {
    const cases: Array<{
      name: string;
      placement?: Partial<SpawnerConfig["placement"]>;
      timingMaxAlive?: number;
      script: (runner: FakeRunner, seq: number, ctx: LuaContextInput) => LuaNextResult;
      expectMessage: string;
      pumpAfter?: number;
      action?: (fc: FakeClock, session: SessionController) => void;
      expectErrorCount?: number;
    }> = [
      {
        name: "runtime error on first call",
        script: (runner, seq) => errorResult(runner, seq, "runtime", "boom"),
        expectMessage: "boom",
      },
      {
        name: "budget error",
        script: (runner, seq) => errorResult(runner, seq, "budget", "instruction budget exceeded"),
        expectMessage: "instruction budget exceeded",
      },
      {
        name: "x out of bounds",
        script: (runner, seq) => spawnResult(runner, seq, 40, 1.5, 0.5),
        expectMessage: "脚本 x/y",
      },
      {
        name: "negative at_ms",
        script: (runner, seq) => spawnResult(runner, seq, -1, 0.5, 0.5),
        expectMessage: "at_ms",
      },
      {
        name: "at_ms over max",
        script: (runner, seq) => spawnResult(runner, seq, 900001, 0.5, 0.5),
        expectMessage: "at_ms",
      },
      {
        name: "NaN coordinate",
        script: (runner, seq) => spawnResult(runner, seq, 40, Number.NaN, 0.5),
        expectMessage: "脚本 x/y",
      },
      {
        name: "too frequent plans",
        script: (runner, seq) =>
          seq === 1 ? spawnResult(runner, seq, 60, 0.2, 0.2) : spawnResult(runner, seq, 70, 0.3, 0.3),
        expectMessage: "生成频率",
        pumpAfter: 65,
      },
      {
        name: "min distance violation",
        placement: { strategy: "uniform", region: { cx: 0.5, cy: 0.5, w: 1, h: 1 }, minDistancePx: 100 },
        timingMaxAlive: 2,
        script: (runner, seq) => spawnResult(runner, seq, seq * 60, 0.5, 0.5),
        expectMessage: "最小间距",
        pumpAfter: 80,
      },
      {
        name: "error after script target spawned",
        script: (runner, seq) =>
          seq === 1 ? spawnResult(runner, seq, 40, 0.2, 0.2) : errorResult(runner, seq, "runtime", "after spawn"),
        expectMessage: "after spawn",
        pumpAfter: 60,
        expectErrorCount: 1,
      },
    ];
    for (const testCase of cases) {
      const errors: string[] = [];
      let runner!: FakeRunner;
      runner = new FakeRunner((ctx, seq) => testCase.script(runner, seq, ctx));
      const { fc, session } = setup(
        {
          durationMs: 1000,
          logSampleHz: 60,
          spawner: spawner({
            placement: { strategy: "uniform", region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 }, minDistancePx: 0, ...testCase.placement },
            ...(testCase.timingMaxAlive
              ? { timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: testCase.timingMaxAlive } }
              : {}),
          }),
        },
        { script: runner, onScriptError: (message) => errors.push(message) },
      );
      await startPlaying(fc, session);
      if (testCase.pumpAfter) {
        pump(fc, testCase.pumpAfter);
        await flushMicrotasks();
      }
      expect(errors.length, testCase.name).toBe(testCase.expectErrorCount ?? 1);
      expect(errors.join(" "), testCase.name).toContain(testCase.expectMessage);
      expect(runner.disposed, testCase.name).toBe(1);
      // 回退后不再调用脚本
      const callsAfterFailure = runner.calls.length;
      // 清掉失败前已存在的脚本目标，确保看到回退生成的均匀靶
      for (let guard = 0; guard < 8 && session.snapshot().frame.targets.length > 0; guard++) {
        const aliveTarget = session.snapshot().frame.targets[0]!;
        const ch = session.snapshot().frame.crosshair;
        session.moveBy(aliveTarget.x - ch.x, aliveTarget.y - ch.y);
        session.click();
        pump(fc, STEP * 2);
        await flushMicrotasks();
      }
      pump(fc, STEP * 2);
      await flushMicrotasks();
      const firstFallbackTarget = session.snapshot().frame.targets[0];
      expect(firstFallbackTarget, testCase.name).toBeDefined();
      const region = testCase.placement?.region ?? { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 };
      const left = (region.cx - region.w / 2) * 800;
      const right = (region.cx + region.w / 2) * 800;
      const top = (region.cy - region.h / 2) * 600;
      const bottom = (region.cy + region.h / 2) * 600;
      expect(firstFallbackTarget!.x, testCase.name).toBeGreaterThanOrEqual(left);
      expect(firstFallbackTarget!.x, testCase.name).toBeLessThanOrEqual(right);
      expect(firstFallbackTarget!.y, testCase.name).toBeGreaterThanOrEqual(top);
      expect(firstFallbackTarget!.y, testCase.name).toBeLessThanOrEqual(bottom);
      pump(fc, 500);
      await flushMicrotasks();
      expect(runner.calls.length, testCase.name).toBe(callsAfterFailure);
      pump(fc, 1200);
      await flushMicrotasks();
      const log = session.snapshot().result!.log!;
      expect(log.events.some((event) => event.type === "spawnerError"), testCase.name).toBe(true);
      expect(() => decodeRoundLog(encodeRoundLog(log)), testCase.name).not.toThrow();
    }
  });

  it("脚本同步抛错按 worker-error 回退；dispose 释放 Worker 且忽略后续过期响应", async () => {
    const errors: string[] = [];
    let runner!: FakeRunner;
    runner = new FakeRunner((_ctx, seq) => {
      if (seq === 1) throw new Error("runner exploded");
      return waitResult(runner, seq);
    });
    const { fc, session } = setup(
      { durationMs: 500, logSampleHz: 60 },
      { script: runner, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(fc, session);
    expect(errors).toEqual(["runner exploded"]);
    expect(runner.disposed).toBe(1);
    expect(session.snapshot().frame.targets).toHaveLength(1);
    session.dispose();
    expect(runner.disposed).toBe(1);
    expect(session.snapshot().state).toBe("idle");

    const pending = new PendingNext();
    const second = new FakeRunner(() => pending.promise);
    const other = setup({ durationMs: 500 }, { script: second });
    await startPlaying(other.fc, other.session);
    other.session.dispose();
    expect(second.disposed).toBe(1);
    pending.resolve(waitResult(second, 1));
    await flushMicrotasks();
    pump(other.fc, 100);
    expect(other.session.snapshot().frame.targets).toHaveLength(0);
  });

  it("V2 日志记录 scriptId/scriptHash/scriptParams 并冻结快照，不写 scriptBeats", async () => {
    let runner!: FakeRunner;
    runner = new FakeRunner((_ctx, seq) => waitResult(runner, seq));
    const scriptParams = { intervalMs: 600, region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 } };
    const { fc, session } = setup(
      {
        durationMs: 200,
        logSampleHz: 60,
        scriptId: "alternate.lua",
        scriptHash: "c".repeat(64),
        scriptParams,
        scriptBeats: [50, 100],
      },
      { script: runner },
    );
    session.start();
    fc.frame();
    await flushMicrotasks();
    scriptParams.intervalMs = 999;
    pump(fc, 260);
    await flushMicrotasks();
    const log = session.snapshot().result!.log!;
    expect(log.scriptId).toBe("alternate.lua");
    expect(log.scriptHash).toBe("c".repeat(64));
    expect(log.config.scriptParams).toEqual({ intervalMs: 600, region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 } });
    const text = JSON.stringify(log.config);
    expect(text).not.toContain("scriptBeats");
    const decoded = decodeRoundLog(encodeRoundLog(log));
    if (decoded.schemaVersion === 2) {
      expect(decoded.config.scriptParams).toEqual({ intervalMs: 600, region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 } });
    }
  });

  it("脚本模式忽略 timing/placement 校验（manual/script 可构造），普通模式仍严格拒绝", () => {
    const runner = new FakeRunner((_ctx, seq) => waitResult(runner, seq));
    expect(() =>
      createSession(
        { clock: fakeClock().clock, rng: () => 0.5, script: runner },
        makeConfig({
          spawner: spawner({
            timing: { mode: "manual", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
            placement: { strategy: "script", region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 }, minDistancePx: 0 },
          }),
        }),
      ),
    ).not.toThrow();
    expect(() =>
      createSession(
        { clock: fakeClock().clock, rng: () => 0.5 },
        makeConfig({
          spawner: spawner({
            timing: { mode: "manual", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
          }),
        }),
      ),
    ).toThrow(/timing.mode/);
    expect(() =>
      createSession(
        { clock: fakeClock().clock, rng: () => 0.5 },
        makeConfig({
          spawner: spawner({
            placement: { strategy: "script", region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 }, minDistancePx: 0 },
          }),
        }),
      ),
    ).toThrow(/placement.strategy/);
  });
});

describe("会话脚本调度：真实 Lua 运行器", () => {
  class NodeLuaRunner implements LuaScriptRunner {
    readonly runId: string;
    readonly scriptId: string;
    readonly scriptHash: string;
    disposed = 0;
    seq = 0;

    constructor(private sandbox: LuaSandbox, runId: string, scriptId: string) {
      this.runId = runId;
      this.scriptId = scriptId;
      this.scriptHash = "e".repeat(64);
    }

    next(ctx: LuaContextInput): Promise<LuaNextResult> {
      const seq = ++this.seq;
      const outcome = this.sandbox.next(ctx);
      if (outcome.kind === "spawn") {
        return Promise.resolve({ kind: "spawn", runId: this.runId, seq, intent: outcome.intent });
      }
      if (outcome.kind === "wait") return Promise.resolve({ kind: "wait", runId: this.runId, seq });
      return Promise.resolve({ kind: "error", runId: this.runId, seq, error: outcome.error });
    }

    dispose(): void {
      if (this.disposed) return;
      this.disposed++;
      this.sandbox.destroy();
    }
  }

  async function realRunner(source: string, runId: string, seed = 11, scriptParams: Record<string, unknown> = {}) {
    const sandbox = await openLuaSandbox({
      wasmLocation: WASM_PATH,
      source,
      scriptId: "real.lua",
      seed,
      params: scriptParams,
      limits: resolveLuaLimits(),
    });
    return new NodeLuaRunner(sandbox, runId, "real.lua");
  }

  it("真实 Lua 脚本：正常生成、命中后等待、结算释放", async () => {
    const runner = await realRunner(`
      function next_spawn(ctx)
        if ctx.stats.hits > 0 or #ctx.targets > 0 then return nil end
        return { at_ms = ctx.time_ms + 40, x = 0.25, y = 0.75 }
      end
    `, "run-real");
    const { fc, session } = setup(
      { durationMs: 500, runId: "run-real", scriptId: "real.lua", scriptHash: runner.scriptHash, logSampleHz: 60 },
      { script: runner },
    );
    await startPlaying(fc, session);
    pump(fc, 55);
    await flushMicrotasks();
    const target = session.snapshot().frame.targets[0]!;
    expect(target.x).toBeCloseTo(200, 6);
    expect(target.y).toBeCloseTo(450, 6);
    const crosshair = session.snapshot().frame.crosshair;
    session.moveBy(target.x - crosshair.x, target.y - crosshair.y);
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    pump(fc, 100);
    await flushMicrotasks();
    expect(session.snapshot().frame.targets).toHaveLength(0);
    expect(runner.seq).toBe(3);
    pump(fc, 400);
    await flushMicrotasks();
    expect(session.snapshot().state).toBe("result");
    expect(runner.disposed).toBe(1);
    const result = session.snapshot().result!;
    expect(result.hits).toHaveLength(1);
    const log = result.log!;
    expect(log.scriptId).toBe("real.lua");
    expect(log.scriptHash).toBe(runner.scriptHash);
    expect(log.events.some((event) => event.type === "hit")).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("真实 Lua 内置位置脚本默认 afterHit：有靶时不重复生成/驱逐，命中后才请求下一靶", async () => {
    const source = composePositionScript(
      "center",
      'function next_spawn(ctx)\n  return position_spawn("center", ctx)\nend',
    );
    const runner = await realRunner(source, "run-real-bundled", 11, { ...POSITION_PARAM_DEFAULTS });
    const { fc, session } = setup(
      {
        durationMs: 600,
        runId: "run-real-bundled",
        scriptId: "center",
        scriptHash: runner.scriptHash,
        logSampleHz: 60,
        scriptParams: { ...POSITION_PARAM_DEFAULTS },
      },
      { script: runner },
    );
    await startPlaying(fc, session);
    pump(fc, 55);
    await flushMicrotasks();
    let target = session.snapshot().frame.targets[0]!;
    expect(target.x).toBeCloseTo(400, 6);
    expect(target.y).toBeCloseTo(300, 6);
    expect(runner.seq).toBe(2);
    // 场上有靶时 afterHit 返回 nil：超过多个 32ms 也不应重复生成或驱逐
    pump(fc, 150);
    await flushMicrotasks();
    expect(runner.seq).toBe(2);
    expect(session.snapshot().frame.targets).toHaveLength(1);
    expect(session.snapshot().frame.targets[0]!.id).toBe(target.id);
    // 命中后才请求下一靶并再次落在中心
    const ch = session.snapshot().frame.crosshair;
    session.moveBy(target.x - ch.x, target.y - ch.y);
    expect(session.click()).toBe(true);
    await flushMicrotasks();
    expect(runner.seq).toBe(3);
    pump(fc, 45);
    await flushMicrotasks();
    const next = session.snapshot().frame.targets[0]!;
    expect(next.id).not.toBe(target.id);
    expect(next.x).toBeCloseTo(400, 6);
    expect(next.y).toBeCloseTo(300, 6);
    pump(fc, 600);
    await flushMicrotasks();
    expect(session.snapshot().state).toBe("result");
    expect(runner.disposed).toBe(1);
    const log = session.snapshot().result!.log!;
    expect(log.config.scriptParams).toEqual(POSITION_PARAM_DEFAULTS);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("真实 Lua 运行期错误：记录 spawnerError、通知并退回均匀生成", async () => {
    const runner = await realRunner('function next_spawn(ctx) error("real boom") end', "run-real-error");
    const errors: string[] = [];
    const { fc, session } = setup(
      { durationMs: 400, runId: "run-real-error", logSampleHz: 60 },
      { script: runner, onScriptError: (message) => errors.push(message) },
    );
    await startPlaying(fc, session);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("real boom");
    expect(runner.disposed).toBe(1);
    expect(session.snapshot().frame.targets).toHaveLength(1);
    const target = session.snapshot().frame.targets[0]!;
    expect(target.x).toBeGreaterThanOrEqual(240);
    expect(target.y).toBeGreaterThanOrEqual(180);
    pump(fc, 500);
    await flushMicrotasks();
    const log = session.snapshot().result!.log!;
    const event = log.events.find((item) => item.type === "spawnerError");
    expect(event?.meta?.message).toContain("real boom");
    expect(log.events.some((item) => item.type === "spawn")).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });
});
