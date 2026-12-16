import { describe, expect, it } from "vitest";
import { createSession } from "../../src/app/session";
import { decodeRoundLog, encodeRoundLog } from "../../src/app/log";
import { defaultSettings } from "../../src/store/migrations";
import type {
  Clock,
  RoundParams,
  SessionConfig,
  SessionController,
  SessionDeps,
  SpawnerConfig,
  TargetSpec,
} from "../../src/model/types";

const STEP = 1000 / 120;

interface FakeClock {
  clock: Clock;
  readonly now: number;
  advance(ms: number): void;
  frame(): void;
}

/** 确定性假时钟：手动推进时间、手动泵一帧。 */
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
    /** 执行当前所有挂起帧回调（每个循环恰好一个）。 */
    frame() {
      const cbs = [...pending.values()];
      pending.clear();
      for (const cb of cbs) cb(now);
    },
  };
}

/** 每帧推进一个固定步长，保证一次 onStep。 */
function pump(fc: FakeClock, ms: number): void {
  const frames = Math.ceil(ms / STEP - 1e-9);
  for (let i = 0; i < frames; i++) {
    fc.advance(STEP);
    fc.frame();
  }
}

/** 消掉循环首帧 dt=0，之后每帧正好一个步长。 */
function settle(fc: FakeClock): void {
  fc.frame();
}

function enterPlaying(fc: FakeClock, session: SessionController): void {
  settle(fc);
  for (let i = 0; i < 2000 && session.snapshot().state !== "playing"; i++) pump(fc, STEP);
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
  return {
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
    ...over,
  };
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
    runId: "run-session",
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
  const session = createSession(
    { clock: fc.clock, rng: () => 0.5, ...deps },
    makeConfig(over),
  );
  return { fc, session };
}

describe("countdown", () => {
  it("倒数显示 3/2/1，结束进入 playing 并生成首个目标；期间点击不计数", () => {
    const { fc, session } = setup({ countdownMs: 3000, durationMs: 5000 });
    session.start();
    settle(fc);

    let snap = session.snapshot();
    expect(snap.state).toBe("countdown");
    expect(snap.frame.hud.countdown).toBe(3);
    expect(session.click()).toBe(false);
    expect(session.snapshot().frame.hud.clicks).toBe(0);

    pump(fc, 1100);
    expect(session.snapshot().frame.hud.countdown).toBe(2);
    pump(fc, 1000);
    expect(session.snapshot().frame.hud.countdown).toBe(1);
    pump(fc, 1000);

    snap = session.snapshot();
    expect(snap.state).toBe("playing");
    expect(snap.frame.hud.countdown).toBeNull();
    expect(snap.frame.targets).toHaveLength(1);
  });

  it("倒数期间 pause 冻结倒计时，恢复后继续", () => {
    const { fc, session } = setup({ countdownMs: 3000 });
    session.start();
    settle(fc);
    pump(fc, 1100);
    expect(session.snapshot().frame.hud.countdown).toBe(2);

    session.pause();
    expect(session.snapshot().state).toBe("paused");
    pump(fc, 5000);
    expect(session.snapshot().state).toBe("paused");

    session.resume();
    expect(session.snapshot().state).toBe("countdown");
    expect(session.snapshot().frame.hud.countdown).toBe(2);
    enterPlaying(fc, session);
    expect(session.snapshot().state).toBe("playing");
  });
});

describe("playing: 命中与点击", () => {
  it("准星在目标中心时命中；空白点击 false 且 clicks+1；Hit 字段正确", () => {
    const { fc, session } = setup({ durationMs: 200 });
    session.start();
    expect(session.snapshot().state).toBe("playing");
    const target = session.snapshot().frame.targets[0];
    expect(target).toBeDefined();

    expect(session.click()).toBe(true);

    // 移到左上角，远离居中目标。
    session.moveBy(-1000, -1000);
    expect(session.snapshot().frame.crosshair).toEqual({ x: 0, y: 0 });
    expect(session.click()).toBe(false);

    expect(session.snapshot().frame.hud.clicks).toBe(2);
    expect(session.snapshot().frame.hud.accuracy).toBe(0.5);

    pump(fc, 200 + STEP);
    const result = session.snapshot().result;
    expect(session.snapshot().state).toBe("result");
    expect(result).not.toBeNull();
    expect(result?.hits).toHaveLength(1);
    expect(result?.clicks).toBe(2);
    expect(result?.seed).toBe(7);
    const hit = result?.hits[0];
    expect(hit?.rt).toBe(1);
    expect(hit?.tMs).toBe(0);
    expect(hit?.x).toBeCloseTo(0.5, 10);
    expect(hit?.y).toBeCloseTo(0.5, 10);
    expect(hit?.targetId).toBe(target.id);
    expect(hit?.targetSpecId).toBe("a");
  });

  it("armedMs 内的点击不算命中但计 clicks", () => {
    const { fc, session } = setup({ durationMs: 2000, spawner: spawner({ targets: [spec({ armedMs: 500 })] }) });
    session.start();
    expect(session.click()).toBe(false);
    expect(session.snapshot().frame.hud.clicks).toBe(1);
    expect(session.snapshot().frame.hud.hits).toBe(0);

    pump(fc, 600);
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.hud.hits).toBe(1);
  });

  it("多段靶达到 hitsRequired 才移除", () => {
    const { session } = setup({ spawner: spawner({ targets: [spec({ hitsRequired: 2 })] }) });
    session.start();
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.targets).toHaveLength(1);
    expect(session.snapshot().frame.hud.hits).toBe(1);
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.targets).toHaveLength(0);
  });
});

describe("playing: 存活期与补位", () => {
  it("lifetimeMs 到期消失；countsAsMiss 计入 misses，延时后补位", () => {
    const { fc, session } = setup({
      durationMs: 3000,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 100, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
        targets: [spec({ lifetimeMs: 300, countsAsMiss: true })],
      }),
    });
    session.start();
    expect(session.snapshot().frame.targets).toHaveLength(1);

    pump(fc, 350);
    let snap = session.snapshot();
    expect(snap.frame.targets).toHaveLength(0);
    expect(snap.result).toBeNull();
    // 1 次生成 + 1 次漏球。
    expect(snap.frame.hud.hits).toBe(0);

    pump(fc, 100);
    snap = session.snapshot();
    expect(snap.frame.targets).toHaveLength(1);

    pump(fc, 3000 + STEP);
    const result = session.snapshot().result;
    expect(result?.misses).toBeGreaterThanOrEqual(2);
    expect(result?.targetsSeen).toBeGreaterThanOrEqual(3);
  });

  it("countsAsMiss=false 的到期不计 misses", () => {
    const { fc, session } = setup({
      durationMs: 5000,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 1000, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
        targets: [spec({ lifetimeMs: 200, countsAsMiss: false })],
      }),
    });
    session.start();
    pump(fc, 250);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    pump(fc, 5000 + STEP);
    const result = session.snapshot().result;
    expect(result?.misses).toBe(0);
    // 到期会持续补位，因此生成数大于 1，但都不计漏球。
    expect(result?.targetsSeen).toBeGreaterThan(1);
  });
});

describe("渲染帧与重开", () => {
  it("frame 中的半径随 sizeCurve 变化", () => {
    const { fc, session } = setup({
      durationMs: 2000,
      spawner: spawner({
        targets: [
          spec({ sizeCurve: { fromPx: 20, toPx: 10, overMs: 1000, easing: "linear" } }),
        ],
      }),
    });
    session.start();
    expect(session.snapshot().frame.targets[0].radiusPx).toBe(20);
    settle(fc);
    pump(fc, 500);
    const { elapsedMs, frame } = session.snapshot();
    // 半径必须与同一帧的 elapsed 一致（渲染尺寸与命中判定同一口径）。
    expect(frame.targets[0].radiusPx).toBeCloseTo(20 - 10 * (elapsedMs / 1000), 6);
  });

  it("restart 重置 cycle 抽取顺序", () => {
    const { fc, session } = setup({
      durationMs: 1000,
      spawner: spawner({
        targetPick: "cycle",
        targets: [spec({ id: "a" }), spec({ id: "b" })],
      }),
    });
    session.start();
    expect(session.snapshot().frame.targets[0].specId).toBe("a");
    session.restart();
    settle(fc);
    expect(session.snapshot().frame.targets[0].specId).toBe("a");
  });

  it("misses 计入准确率分母", () => {
    const { fc, session } = setup({
      durationMs: 2000,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 100, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
        targets: [spec({ lifetimeMs: 200, countsAsMiss: true })],
      }),
    });
    session.start();
    const target = session.snapshot().frame.targets[0];
    session.moveBy(target.x - 400, target.y - 300);
    expect(session.click()).toBe(true);
    pump(fc, 400);
    // hits=1, clicks=1, misses=1 → 1 / 2
    expect(session.snapshot().frame.hud.accuracy).toBeCloseTo(0.5, 6);
  });
});

describe("暂停、记录精度与失败快", () => {
  it("倒数中暂停仍显示被冻结的数字", () => {
    const { fc, session } = setup({ countdownMs: 3000, durationMs: 10000 });
    session.start();
    settle(fc);
    pump(fc, 1000);
    expect(session.snapshot().frame.hud.countdown).toBe(2);

    session.pause();
    expect(session.snapshot().state).toBe("paused");
    expect(session.snapshot().frame.hud.countdown).toBe(2);
    pump(fc, 500);
    expect(session.snapshot().frame.hud.countdown).toBe(2);
  });

  it("第二靶命中时 rt 与 tMs 不混淆", () => {
    const { fc, session } = setup({
      durationMs: 1000,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 100, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
      }),
    });
    session.start();
    settle(fc);

    const first = session.snapshot().frame.targets[0];
    session.moveBy(first.x - 400, first.y - 300);
    expect(session.click()).toBe(true);

    pump(fc, 150);
    const second = session.snapshot().frame.targets[0];
    expect(second.bornAtMs).toBeGreaterThan(0);
    session.moveBy(second.x - first.x, second.y - first.y);
    expect(session.click()).toBe(true);

    pump(fc, 1200);
    const hits = session.snapshot().result?.hits ?? [];
    expect(hits).toHaveLength(2);
    const hit = hits[1];
    expect(hit.rt).toBeGreaterThan(0);
    expect(hit.tMs).toBeGreaterThan(hit.rt ?? 0);
    // tMs - rt 必须回到该靶的出现时刻。
    expect(Math.abs((hit.tMs ?? 0) - hit.rt - second.bornAtMs)).toBeLessThanOrEqual(1);
  });

  it("到期只计 misses，不污染 targetsSeen", () => {
    const { fc, session } = setup({
      durationMs: 500,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 10000, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
        targets: [spec({ lifetimeMs: 100, countsAsMiss: true })],
      }),
    });
    session.start();
    settle(fc);
    pump(fc, 200);
    expect(session.snapshot().frame.targets).toHaveLength(0);
    pump(fc, 400);
    const result = session.snapshot().result;
    expect(result?.targetsSeen).toBe(1);
    expect(result?.misses).toBe(1);
  });

  it("固定时刻独立出靶，替换未命中的靶，暂停不推进", () => {
    const { fc, session } = setup({ spawner: spawner({
      timing: { mode: "interval", delayMs: 100, jitterMs: 0, intervalMs: 300, maxAlive: 1 },
    }) });
    session.start();
    settle(fc);
    expect(session.click()).toBe(false);
    pump(fc, 140);
    expect(session.click()).toBe(true);
    session.pause();
    pump(fc, 500);
    session.resume();
    expect(session.click()).toBe(false);
    pump(fc, 1000);
    // 第 2 靶被替换计漏球；局末仍在场的第 3 靶是截断，不是自然到期漏球。
    expect(session.snapshot().result).toMatchObject({ targetsSeen: 3, misses: 1 });
  });

  it("音乐按选定拍数提前出靶，记录命中与鼓点的时间差", () => {
    const { fc, session } = setup({ spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [300, 550, 800], beatStep: 2, leadMs: 120 },
    }) });
    session.start();
    settle(fc);
    pump(fc, 140);
    expect(session.click()).toBe(false);
    pump(fc, 180);
    expect(session.click()).toBe(true);
    pump(fc, 250);
    expect(session.click()).toBe(false);
    pump(fc, 500);
    const result = session.snapshot().result!;
    expect(result.targetsSeen).toBe(2);
    expect(result.hits[0].beatOffsetMs).toBeGreaterThan(0);
  });

  it("自动提前量从历史均值切换到本局命中耗时，中心位置不随随机数变化", () => {
    const { fc, session } = setup({ spawner: spawner({
      placement: { ...spawner().placement, strategy: "center" },
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [400, 900], initialLeadMs: 300, leadMs: 0 },
    }) }, {rng: () => 0});
    session.start();
    settle(fc);
    pump(fc, 80);
    expect(session.click()).toBe(false);
    pump(fc, 120);
    expect(session.click()).toBe(true);
    pump(fc, 500);
    expect(session.click()).toBe(false);
    pump(fc, 150);
    expect(session.click()).toBe(true);
  });

  it("跟拍：出靶在拍前，命中记录相对鼓点的偏差", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000], beatStep: 1, leadMs: 200 },
      }) });
    session.start();
    settle(fc);
    pump(fc, 780);
    expect(session.click()).toBe(false);
    pump(fc, 190);
    expect(session.click()).toBe(true);
    pump(fc, 1400);
    const hit = session.snapshot().result!.hits[0];
    expect(Math.abs(hit.beatOffsetMs ?? 99)).toBeLessThan(60);
    expect(hit.beatOffsetMs).toBeLessThan(0);
  });

  it("跟拍：拍后 120 ms 未命中即漏球，不等下一次出靶", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000], beatStep: 1, leadMs: 200 },
      }) });
    session.start();
    settle(fc);
    pump(fc, 810);
    pump(fc, 320);
    expect(session.click()).toBe(false);
    pump(fc, 1100);
    expect(session.snapshot().result).toMatchObject({ targetsSeen: 1, misses: 1 });
  });

  it("跟拍：鼓点过密时整拍跳过，不压缩提前量", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000, 1150, 1300, 1450, 1600], beatStep: 1, leadMs: 200 },
      }) });
    session.start();
    settle(fc);
    pump(fc, 810);
    pump(fc, 450);
    expect(session.click()).toBe(true);
    pump(fc, 1000);
    const result = session.snapshot().result!;
    // 第一靶过期漏球；第二靶被命中后让出位置，第三拍（1600）照常按拍前 200 出现。
    expect(result.targetsSeen).toBe(3);
    expect(result.hits[0].beatOffsetMs).toBeLessThan(-150);
    // 第一靶拍后到期漏球；局末仍在场的第三靶同样算未命中。
    expect(result.misses).toBe(2);
  });

  it("跟拍：暂停不推进拍，恢复后仍按原窗口判定", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000], beatStep: 1, leadMs: 200 },
      }) });
    session.start();
    settle(fc);
    pump(fc, 810);
    session.pause();
    pump(fc, 600);
    session.resume();
    pump(fc, 180);
    expect(session.click()).toBe(true);
  });

  it("跟拍存活：固定时长从出现起算，超时记漏球", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000], beatStep: 1, leadMs: 200, lifetime: { mode: "time", ms: 400 } },
      }) });
    session.start();
    settle(fc);
    pump(fc, 810);
    pump(fc, 400);
    expect(session.click()).toBe(false);
    pump(fc, 1100);
    expect(session.snapshot().result).toMatchObject({ targetsSeen: 1, misses: 1 });
  });

  it("跟拍存活：保持数量时新靶挤掉最老的未命中靶", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 3,
        beatsMs: [1000, 1500, 2000], beatStep: 1, leadMs: 200, lifetime: { mode: "count", limit: 2 } },
      }) });
    session.start();
    settle(fc);
    pump(fc, 2300);
    const result = session.snapshot().result!;
    expect(result.targetsSeen).toBe(3);
    // 第 3 靶出现时挤掉第 1 靶；局末仍在场的两靶算截断，不计到期漏球。
    expect(result.misses).toBe(1);
    expect(result.hits).toEqual([]);
  });

  it("跟拍存活：一直存活时不因时间或下一拍消失", () => {
    const { fc, session } = setup({ durationMs: 2200, spawner: spawner({
      timing: { mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [1000], beatStep: 1, leadMs: 200, lifetime: { mode: "sticky" } },
      }) });
    session.start();
    settle(fc);
    pump(fc, 810);
    pump(fc, 1200);
    expect(session.click()).toBe(true);
    pump(fc, 300);
    const result = session.snapshot().result!;
    expect(result.hits[0].beatOffsetMs).toBeGreaterThan(900);
  });

  it("未实现的调度/放置/运动模式立即抛错", () => {
    expect(() =>
      setup({
        spawner: spawner({
          timing: { mode: "manual", delayMs: 0, jitterMs: 0, intervalMs: 100, maxAlive: 1 },
        }),
      }),
    ).toThrow(/timing.mode/);

    expect(() =>
      setup({
        spawner: spawner({
          placement: {
            strategy: "sequence",
            region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 },
            minDistancePx: 0,
          },
        }),
      }),
    ).toThrow(/placement.strategy/);

    expect(() =>
      setup({
        spawner: spawner({
          targets: [
            spec({ motion: { kind: "linear", vxPxPerSec: 100, vyPxPerSec: 0, bounce: false } }),
          ],
        }),
      }),
    ).toThrow(/motion/);
  });
});

describe("生成位置相邻约束", () => {
  const canvas = { w: 800, h: 600 };
  const xPlacement = { strategy: "x" as const, region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 }, minDistancePx: 0, maxDeltaXPx: 0 };

  function scriptedRng(values: number[]): () => number {
    let i = 0;
    return () => values[Math.min(i++, values.length - 1)]!;
  }

  function hitCurrent(fc: FakeClock, session: SessionController): void {
    const target = session.snapshot().frame.targets[0]!;
    const crosshair = session.snapshot().frame.crosshair;
    session.moveBy(target.x - crosshair.x, target.y - crosshair.y);
    expect(session.click()).toBe(true);
    pump(fc, STEP);
  }

  it("afterHit：上一靶命中移除后，下一靶仍按生成顺序受 X 阈值约束", () => {
    const rng = scriptedRng([0.5, 0.1, 0.2, 0.3, 0.4, 0.9, 0.8]);
    const { fc, session } = setup({ spawner: spawner({ placement: xPlacement }) }, { rng });
    session.start();
    settle(fc);
    const first = session.snapshot().frame.targets[0]!;
    expect(first.x).toBeCloseTo(240 + 0.1 * 320, 9);
    expect(first.y).toBeCloseTo(180 + 0.2 * 240, 9);
    hitCurrent(fc, session);
    const second = session.snapshot().frame.targets[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.x).toBeCloseTo(first.x, 9);
    // 若错误地当作“无存活靶”重新均匀采样，x 会落到 240+0.9*320。
    expect(second.x).not.toBeCloseTo(240 + 0.9 * 320, 6);
    expect(second.y).toBeCloseTo(180 + 0.8 * 240, 9);
  });

  it("interval：旧靶过期移除后，新靶仍与上一生成靶比较", () => {
    const rng = scriptedRng([0.5, 0.1, 0.2, 0.4, 0.9, 0.8]);
    const { fc, session } = setup({ spawner: spawner({
      placement: xPlacement,
      timing: { mode: "interval", delayMs: 0, jitterMs: 0, intervalMs: 100, maxAlive: 1 },
    }) }, { rng });
    session.start();
    settle(fc);
    const first = session.snapshot().frame.targets[0]!;
    pump(fc, 110);
    const second = session.snapshot().frame.targets[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.x).toBeCloseTo(first.x, 9);
    expect(second.x).not.toBeCloseTo(240 + 0.9 * 320, 6);
    expect(second.y).toBeCloseTo(180 + 0.8 * 240, 9);
  });

  it("music count 策略：旧靶被替换后仍与上一生成靶比较", () => {
    const rng = scriptedRng([0.5, 0.1, 0.2, 0.4, 0.9, 0.8]);
    const { fc, session } = setup({ durationMs: 500, spawner: spawner({
      placement: xPlacement,
      timing: {
        mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1,
        beatsMs: [50, 150], beatStep: 1, leadMs: 20,
        lifetime: { mode: "count", ms: 1200, limit: 1 },
      },
    }) }, { rng });
    session.start();
    settle(fc);
    pump(fc, 40);
    const first = session.snapshot().frame.targets[0]!;
    pump(fc, 110);
    const second = session.snapshot().frame.targets[0]!;
    expect(second.id).not.toBe(first.id);
    expect(second.x).toBeCloseTo(first.x, 9);
    expect(second.x).not.toBeCloseTo(240 + 0.9 * 320, 6);
    expect(second.y).toBeCloseTo(180 + 0.8 * 240, 9);
  });

  it("restart 后首靶不再受上一局位置限制", () => {
    const rng = scriptedRng([0.5, 0.1, 0.2, 0.4, 0.9, 0.8]);
    const { session } = setup({ spawner: spawner({ placement: xPlacement }) }, { rng });
    session.start();
    const first = session.snapshot().frame.targets[0]!;
    expect(first.x).toBeCloseTo(240 + 0.1 * 320, 9);
    session.restart();
    const restarted = session.snapshot().frame.targets[0]!;
    expect(restarted.id).toBe("t1");
    expect(restarted.x).toBeCloseTo(240 + 0.9 * 320, 9);
  });

  it("circle/center 策略在会话中可用且落在区域/画布内", () => {
    const { session } = setup({ spawner: spawner({
      placement: {
        strategy: "circle",
        region: { cx: 0.5, cy: 0.5, w: 0.4, h: 0.4 },
        minDistancePx: 0,
        circleRadiusPx: 40,
      },
    }) });
    session.start();
    const target = session.snapshot().frame.targets[0]!;
    expect(Math.hypot(target.x - canvas.w / 2, target.y - canvas.h / 2)).toBeLessThanOrEqual(40 + 1e-9);
    expect(target.x).toBeGreaterThanOrEqual(240);
    expect(target.x).toBeLessThanOrEqual(560);
    expect(target.y).toBeGreaterThanOrEqual(180);
    expect(target.y).toBeLessThanOrEqual(420);
  });
});

describe("行为日志", () => {
  it("开启采样时记录样本与事件", () => {
    const { fc, session } = setup({ durationMs: 1000, logSampleHz: 60 });
    session.start();
    settle(fc);

    const target = session.snapshot().frame.targets[0];
    session.moveBy(target.x - 400, target.y - 300);
    expect(session.click()).toBe(true);

    pump(fc, 100);
    session.pause();
    session.resume();
    pump(fc, 1100);

    const log = session.snapshot().result?.log;
    expect(log).not.toBeNull();
    expect(log?.sampleHz).toBe(60);
    const n = log?.columns.tUs.length ?? 0;
    expect(n).toBeGreaterThan(50);
    expect(n).toBeLessThanOrEqual(62);

    const types = new Set(log?.events.map((e) => e.type));
    for (const type of ["spawn", "click", "hit", "pause", "resume"] as const) {
      expect(types.has(type)).toBe(true);
    }
  });

  it("把输入频率与状态位写进日志", () => {
    const { fc, session } = setup(
      { durationMs: 400, logSampleHz: 60 },
      { inputHz: () => 108, flags: () => 2 },
    );
    session.start();
    settle(fc);
    pump(fc, 500);
    const log = session.snapshot().result?.log;
    expect(log?.inputHz).toBe(108);
    expect(log?.columns.flags.length).toBeGreaterThan(0);
    expect([...(log?.columns.flags ?? [])].every((f) => f === 2)).toBe(true);
  });

  it("未开启时不产生日志", () => {
    const { fc, session } = setup({ durationMs: 300 });
    session.start();
    settle(fc);
    pump(fc, 400);
    expect(session.snapshot().result?.log).toBeNull();
  });

  it("命中音诊断只在成功命中时调用一次，零基索引写入 hit.meta 且不污染空枪", () => {
    const calls: number[] = [];
    const { fc, session } = setup({ durationMs: 3000, logSampleHz: 60 }, {
      onHitAudio: (index) => {
        calls.push(index);
        return { audio: "pack", gain: 0.2, sampleIndex: index };
      },
    });
    session.start();
    settle(fc);
    const first = session.snapshot().frame.targets[0]!;
    const start = session.snapshot().frame.crosshair;
    session.moveBy(first.x - start.x, first.y - start.y);
    expect(session.click()).toBe(true);

    const atFirst = session.snapshot().frame.crosshair;
    session.moveBy(-atFirst.x + 1, -atFirst.y + 1);
    expect(session.click()).toBe(false);

    pump(fc, STEP);
    const second = session.snapshot().frame.targets[0]!;
    const beforeSecond = session.snapshot().frame.crosshair;
    session.moveBy(second.x - beforeSecond.x, second.y - beforeSecond.y);
    expect(session.click()).toBe(true);

    pump(fc, 3100);
    const log = session.snapshot().result?.log;
    const events = log?.events ?? [];
    expect(calls).toEqual([0, 1]);
    const expectedMeta = [
      { audio: "pack", gain: 0.2, sampleIndex: 0 },
      { audio: "pack", gain: 0.2, sampleIndex: 1 },
    ];
    expect(events.filter((event) => event.type === "hit").map((event) => event.meta)).toEqual(expectedMeta);
    const decoded = decodeRoundLog(encodeRoundLog(log!));
    expect(decoded.events.filter((event) => event.type === "hit").map((event) => event.meta))
      .toEqual(expectedMeta);
    expect(events.filter((event) => event.type === "click")[1]).toMatchObject({
      targetId: null, hit: 0,
    });
  });

  it("boost 命中音 meta 原样写入日志并通过编码往返", () => {
    const { fc, session } = setup({ durationMs: 300, logSampleHz: 60 }, {
      onHitAudio: () => ({
        audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
      }),
    });
    session.start();
    settle(fc);
    const target = session.snapshot().frame.targets[0]!;
    const start = session.snapshot().frame.crosshair;
    session.moveBy(target.x - start.x, target.y - start.y);
    expect(session.click()).toBe(true);
    pump(fc, 400);
    const log = session.snapshot().result?.log;
    const expected = {
      audio: "boost", gain: 0.72, boost: 1.5, boostDb: 6, durationMs: 150, boostClipped: 0,
    };
    expect(log?.events.find((event) => event.type === "hit")?.meta).toEqual(expected);
    const decoded = decodeRoundLog(encodeRoundLog(log!));
    expect(decoded.events.find((event) => event.type === "hit")?.meta).toEqual(expected);
  });

  it("未开启日志时仍触发命中音，但不产生日志", () => {
    const calls: number[] = [];
    const { fc, session } = setup({ durationMs: 300 }, {
      onHitAudio: (index) => {
        calls.push(index);
        return { audio: "pack", gain: 0.5, sampleIndex: 0 };
      },
    });
    session.start();
    settle(fc);
    const target = session.snapshot().frame.targets[0]!;
    const start = session.snapshot().frame.crosshair;
    session.moveBy(target.x - start.x, target.y - start.y);
    expect(session.click()).toBe(true);
    pump(fc, 400);
    expect(calls).toEqual([0]);
    expect(session.snapshot().result?.log).toBeNull();
  });

  it("命中音回调抛错不破坏命中计数与目标状态，hit 事件记录 failed 诊断", () => {
    const { fc, session } = setup({ durationMs: 300, logSampleHz: 60 }, {
      onHitAudio: () => {
        throw new Error("audio failed");
      },
    });
    session.start();
    settle(fc);
    const target = session.snapshot().frame.targets[0]!;
    const start = session.snapshot().frame.crosshair;
    session.moveBy(target.x - start.x, target.y - start.y);
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.hud.hits).toBe(1);
    expect(session.snapshot().frame.targets.some((item) => item.id === target.id)).toBe(false);
    pump(fc, STEP);
    const next = session.snapshot().frame.targets[0];
    expect(next?.id).not.toBe(target.id);
    pump(fc, 400);
    const hitEvent = session.snapshot().result?.log?.events.find((event) => event.type === "hit");
    expect(hitEvent).toBeDefined();
    expect(hitEvent?.meta).toEqual({ audio: "silent", gain: 0, reason: "failed" });
  });
});

describe("M22 行为日志契约", () => {
  it("多步合一帧时只采样一次并按实际时间计丢样槽，静止重复位置保留", () => {
    const { fc, session } = setup({ durationMs: 500, logSampleHz: 60 }, { flags: () => 1 });
    session.start();
    fc.frame();
    fc.advance(100);
    fc.frame();
    fc.advance(100);
    fc.frame();
    pump(fc, 400);
    const log = session.snapshot().result!.log!;
    expect(log.sampleHz).toBe(60);
    expect([...log.columns.tUs.slice(0, 3)]).toEqual([0, 100_000, 200_000]);
    expect([...log.columns.x.slice(0, 3)]).toEqual([0.5, 0.5, 0.5]);
    expect([...log.columns.y.slice(0, 3)]).toEqual([0.5, 0.5, 0.5]);
    expect(log.columns.tUs[2]! - log.columns.tUs[1]!).toBe(100_000);
    expect(log.droppedSamples).toBeGreaterThanOrEqual(10);
    expect([...log.columns.flags].every((flag) => flag === 1)).toBe(true);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("记录每次命中与最终移除原因，事件携带点击位置与空点 null", () => {
    const { fc, session } = setup({
      durationMs: 1000,
      logSampleHz: 60,
      spawner: spawner({
        timing: { mode: "afterHit", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 1 },
        targets: [spec({ hitsRequired: 2, radiusPx: 30 })],
      }),
    });
    session.start();
    settle(fc);
    pump(fc, STEP);
    const first = session.snapshot().frame.targets[0]!;
    const start = session.snapshot().frame.crosshair;
    session.moveBy(first.x - start.x, first.y - start.y);
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.targets.some((t) => t.id === first.id)).toBe(true);
    session.moveBy(-first.x + 1, -first.y + 1);
    expect(session.click()).toBe(false);
    const atCorner = session.snapshot().frame.crosshair;
    session.moveBy(first.x - atCorner.x, first.y - atCorner.y);
    expect(session.click()).toBe(true);
    expect(session.snapshot().frame.targets.some((t) => t.id === first.id)).toBe(false);
    pump(fc, STEP);
    expect(session.snapshot().frame.targets[0]?.id).not.toBe(first.id);
    pump(fc, 1100);

    const result = session.snapshot().result!;
    const log = result.log!;
    expect(log.runId).toBe("run-session");
    expect(log.targets).toHaveLength(2);
    expect(log.targets[0]).toMatchObject({ targetId: 1, endReason: 1, specId: 0 });
    expect(log.targets[1]).toMatchObject({ targetId: 2, endReason: 4 });
    const hits = log.events.filter((event) => event.type === "hit");
    expect(hits.map((event) => event.targetId)).toEqual([1, 1]);
    expect(hits[0]?.rtUs).toBeGreaterThan(0);
    const clicks = log.events.filter((event) => event.type === "click");
    expect(clicks).toHaveLength(3);
    expect(clicks[0]).toMatchObject({ targetId: 1, hit: 1 });
    expect(clicks[0]?.x).toBeCloseTo(first.x / 800, 6);
    expect(clicks[0]?.y).toBeCloseTo(first.y / 600, 6);
    expect(clicks[1]).toMatchObject({ targetId: null, hit: 0 });
    expect(clicks[2]).toMatchObject({ targetId: 1, hit: 1 });
    expect(log.events.map((event) => event.tUs)).toEqual(
      [...log.events.map((event) => event.tUs)].sort((a, b) => a - b),
    );
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
    expect(result.misses).toBe(0);
  });

  it("最终时限区分自然到期与截断，同时到期算到期", () => {
    const { fc, session } = setup({
      durationMs: 650,
      logSampleHz: 60,
      spawner: spawner({
        timing: {
          mode: "music", delayMs: 0, jitterMs: 0, intervalMs: 0, maxAlive: 3,
          beatsMs: [200, 400, 600], beatStep: 1, leadMs: 200,
          lifetime: { mode: "time", ms: 300 },
        },
      }),
    });
    session.start();
    settle(fc);
    pump(fc, 750);
    const result = session.snapshot().result!;
    const log = result.log!;
    expect(log.targets.map((row) => ({ id: row.targetId, reason: row.endReason, spawn: row.spawnUs, end: row.endUs })))
      .toEqual([
        { id: 1, reason: 2, spawn: 0, end: 300_000 },
        { id: 2, reason: 2, spawn: 200_000, end: 500_000 },
        { id: 3, reason: 4, spawn: 400_000, end: 650_000 },
      ]);
    expect(result.misses).toBe(2);
    expect(log.events.filter((event) => event.type === "miss").map((event) => event.targetId))
      .toEqual([1, 2]);
    expect(() => decodeRoundLog(encodeRoundLog(log))).not.toThrow();
  });

  it("超过 255 的靶点 ID 不取模且全部靶点各一行", () => {
    const { fc, session } = setup({
      durationMs: 2200,
      logSampleHz: 60,
      spawner: spawner({
        timing: { mode: "interval", delayMs: 0, jitterMs: 0, intervalMs: STEP, maxAlive: 1 },
      }),
    });
    session.start();
    pump(fc, 2300);
    const log = session.snapshot().result!.log!;
    expect(log.targets.length).toBeGreaterThan(255);
    expect(log.targets[256]?.targetId).toBe(257);
    expect(log.targets.at(-1)?.targetId).toBe(log.targets.length);
    expect(log.targets.every((row, index) => row.targetId === index + 1)).toBe(true);
    expect(log.targets.at(-1)?.endReason).toBe(4);
    expect(log.events.some((event) => (event.targetId ?? 0) > 255)).toBe(true);
    const decoded = decodeRoundLog(encodeRoundLog(log));
    expect(decoded.schemaVersion).toBe(2);
    if (decoded.schemaVersion === 2) expect(decoded.targets).toHaveLength(log.targets.length);
  });

  it("日志快照冻结开局设置，不回读后续修改", () => {
    const settings = defaultSettings();
    const { fc, session } = setup({ durationMs: 100, logSampleHz: 60, settings });
    session.start();
    settings.sensitivity = 0.99;
    settle(fc);
    pump(fc, 150);
    const log = session.snapshot().result!.log!;
    expect(log.config.settings.sensitivity).toBe(0.42);
    expect(log.config.settings.schemaVersion).toBe(1);
    expect(log.runId).toBe("run-session");
    expect(log.scriptId).toBeNull();
    expect(log.scriptHash).toBeNull();
  });

  it("日志关闭时不采集事件或采样", () => {
    const { fc, session } = setup({ durationMs: 100, logSampleHz: 0 });
    session.start();
    settle(fc);
    pump(fc, 150);
    expect(session.snapshot().result?.log).toBeNull();
  });
});

describe("计时与结束", () => {
  it("durationMs 到点转 result，onEnd 只触发一次", () => {
    const { fc, session } = setup({ durationMs: 500 });
    const ends: number[] = [];
    session.onEnd((r) => ends.push(r.durationMs));
    session.start();
    settle(fc);
    pump(fc, 500 + 2 * STEP);

    expect(session.snapshot().state).toBe("result");
    expect(ends).toEqual([500]);
    expect(session.snapshot().result?.durationMs).toBe(500);

    pump(fc, 1000);
    expect(ends).toHaveLength(1);
  });

  it("pause 期间 elapsed 不增长，resume 后继续且不追帧", () => {
    const { fc, session } = setup({ durationMs: 5000 });
    session.start();
    pump(fc, 200);
    const before = session.snapshot().elapsedMs;
    expect(before).toBeGreaterThan(0);

    session.pause();
    pump(fc, 1000);
    expect(session.snapshot().elapsedMs).toBe(before);
    expect(session.snapshot().remainingMs).toBeGreaterThan(5000 - before - 1);

    session.resume();
    pump(fc, 100);
    const after = session.snapshot().elapsedMs;
    expect(after).toBeGreaterThan(before);
    expect(after - before).toBeLessThanOrEqual(150);
  });

  it("restart 清空本局数据回到倒数，并可再次触发 onEnd", () => {
    const { fc, session } = setup({ countdownMs: 500, durationMs: 300 });
    const ends: number[] = [];
    session.onEnd((r) => ends.push(r.durationMs));

    session.start();
    enterPlaying(fc, session);
    pump(fc, 300 + STEP);
    expect(session.snapshot().state).toBe("result");
    expect(ends).toHaveLength(1);

    session.restart();
    const snap = session.snapshot();
    expect(snap.state).toBe("countdown");
    expect(snap.elapsedMs).toBe(0);
    expect(snap.result).toBeNull();
    expect(snap.frame.hud.hits).toBe(0);
    expect(snap.frame.hud.clicks).toBe(0);

    enterPlaying(fc, session);
    pump(fc, 300 + STEP);
    expect(session.snapshot().state).toBe("result");
    expect(ends).toHaveLength(2);
  });
});

describe("准星与 dispose", () => {
  it("初始居中，moveBy 相对移动并夹在画布内", () => {
    const { session } = setup();
    expect(session.snapshot().frame.crosshair).toEqual({ x: 400, y: 300 });
    session.moveBy(-1000, -1000);
    expect(session.snapshot().frame.crosshair).toEqual({ x: 0, y: 0 });
    session.moveBy(5000, 5000);
    expect(session.snapshot().frame.crosshair).toEqual({ x: 800, y: 600 });
  });

  it("dispose 后停止循环且不再触发结束回调", () => {
    const { fc, session } = setup({ durationMs: 100 });
    const ends: number[] = [];
    session.onEnd((r) => ends.push(r.durationMs));
    session.start();
    session.dispose();
    pump(fc, 500);
    expect(ends).toHaveLength(0);
    expect(session.snapshot().state).toBe("idle");
  });
});
