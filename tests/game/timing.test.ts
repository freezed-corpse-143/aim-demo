import { describe, expect, it } from "vitest";
import { createLoop } from "../../src/game/loop";
import { createPointerTracker } from "../../src/game/pointer";
import { createSampler } from "../../src/game/sampler";
import type { Clock, PointerSample } from "../../src/model/types";

/** 确定性假时钟：手动推进时间、手动泵一帧。 */
function fakeClock(startMs = 0) {
  let now = startMs;
  let seq = 0;
  let requests = 0;
  const pending = new Map<number, (tMs: number) => void>();
  const cancelled: number[] = [];

  const clock: Clock = {
    now: () => now,
    requestFrame(cb) {
      requests++;
      const h = ++seq;
      pending.set(h, cb);
      return h;
    },
    cancelFrame(h) {
      cancelled.push(h);
      pending.delete(h);
    },
  };

  return {
    clock,
    get requests() {
      return requests;
    },
    get cancelled() {
      return cancelled;
    },
    get pendingCount() {
      return pending.size;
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

function makeLoop(stepMs: number, maxCatchUpMs: number) {
  const fc = fakeClock();
  const stats = {
    steps: 0,
    stepDts: [] as number[],
    renders: [] as Array<{ alpha: number; tMs: number }>,
  };
  const loop = createLoop(fc.clock, {
    stepMs,
    maxCatchUpMs,
    onStep(dt) {
      stats.steps++;
      stats.stepDts.push(dt);
    },
    onRender(alpha, tMs) {
      stats.renders.push({ alpha, tMs });
    },
  });
  return { fc, loop, stats };
}

const sample = (tMs: number, dx = 0, dy = 0): PointerSample => ({ tMs, dx, dy });

describe("loop", () => {
  it("16.6ms 帧、stepMs=1000/120 时按累积时间推进且无漂移", () => {
    const stepMs = 1000 / 120;
    const { fc, loop, stats } = makeLoop(stepMs, 250);
    loop.start();
    fc.frame(); // t=0，首帧 dt=0
    const frames = 60;
    for (let i = 0; i < frames; i++) {
      fc.advance(16.6);
      fc.frame();
    }
    const elapsed = frames * 16.6;
    const expected = elapsed / stepMs;
    // 每次步进都恰好是 stepMs，且总步数与理论值相差不超过 1。
    for (const dt of stats.stepDts) expect(dt).toBe(stepMs);
    expect(Math.abs(stats.steps - expected)).toBeLessThanOrEqual(1);
    // 每帧一次渲染，alpha 在 [0, 1)。
    expect(stats.renders).toHaveLength(frames + 1);
    for (const r of stats.renders) {
      expect(r.alpha).toBeGreaterThanOrEqual(0);
      expect(r.alpha).toBeLessThan(1);
    }
  });

  it("500ms 卡顿在 maxCatchUpMs=100 时最多追 100ms 的步数", () => {
    const { fc, loop, stats } = makeLoop(10, 100);
    loop.start();
    fc.frame(); // t=0
    fc.advance(500);
    fc.frame();
    expect(stats.steps).toBe(10); // acc 被截到 100ms
    expect(stats.stepDts.every((dt) => dt === 10)).toBe(true);
    // 丢弃的时间不残留：下一帧无步进。
    fc.frame();
    expect(stats.steps).toBe(10);
  });

  it("暂停清空累加器，恢复后不追帧", () => {
    const { fc, loop, stats } = makeLoop(10, 200);
    loop.start();
    fc.frame(); // t=0
    fc.advance(5);
    fc.frame(); // acc=5，未满一步

    loop.setPaused(true);
    expect(loop.paused).toBe(true);
    expect(loop.running).toBe(true);

    // 暂停期间仍跑 rAF：不步进，alpha=0，且时间戳被重置。
    for (let i = 0; i < 3; i++) {
      fc.advance(300);
      fc.frame();
    }
    expect(stats.steps).toBe(0);
    expect(stats.renders.at(-1)!.alpha).toBe(0);

    loop.setPaused(false);
    fc.advance(10);
    fc.frame(); // 恢复首帧：dt=0，建立基准
    expect(stats.steps).toBe(0);
    fc.advance(10);
    fc.frame(); // 正常一步
    expect(stats.steps).toBe(1);
  });

  it("start 幂等；stop 只取消一个挂起帧且可重启", () => {
    const { fc, loop } = makeLoop(10, 100);
    loop.start();
    loop.start();
    expect(loop.running).toBe(true);
    expect(fc.requests).toBe(1);
    expect(fc.pendingCount).toBe(1);

    fc.frame(); // 执行帧并调度下一帧
    expect(fc.requests).toBe(2);
    expect(fc.pendingCount).toBe(1);

    loop.stop();
    expect(loop.running).toBe(false);
    expect(fc.cancelled).toEqual([2]);
    expect(fc.pendingCount).toBe(0);

    loop.stop(); // 幂等停：不再取消
    expect(fc.cancelled).toHaveLength(1);

    loop.start();
    expect(fc.requests).toBe(3);
    expect(fc.pendingCount).toBe(1);
  });
});

describe("sampler", () => {
  it("120Hz 每秒发出 120±1 次，60Hz 同理", () => {
    for (const hz of [60, 120] as const) {
      const s = createSampler(hz);
      let count = 0;
      for (let t = 0; t <= 1000; t++) if (s.due(t)) count++;
      expect(Math.abs(count - hz)).toBeLessThanOrEqual(1);
    }
  });

  it("首次调用立即到期，之后对齐网格；hz=0 恒 false；reset 后再次立即到期", () => {
    const s = createSampler(120);
    expect(s.due(0)).toBe(true);
    expect(s.due(1)).toBe(false);
    expect(s.due(8)).toBe(false); // 8 < 1000/120
    expect(s.due(9)).toBe(true); // 网格点 8.333 已被跨过

    const z = createSampler(0);
    for (const t of [0, 1, 1000, 5000]) expect(z.due(t)).toBe(false);

    s.reset();
    expect(s.due(100)).toBe(true);
    expect(s.due(101)).toBe(false);
  });
});

describe("pointer", () => {
  it("默认保留最近 240 个样本，consume 按顺序取空", () => {
    const p = createPointerTracker();
    for (let i = 0; i < 300; i++) p.push(sample(i, 1, 2));

    expect(p.stats().events).toBe(300);
    const out = p.consume();
    expect(out).toHaveLength(240);
    expect(out[0].tMs).toBe(60);
    expect(out[239].tMs).toBe(299);
    expect(p.consume()).toEqual([]);
    expect(p.stats()).toEqual({ events: 300, hz: 0, totalDx: 0, totalDy: 0 });
  });

  it("hz 按 1000ms 窗口统计，并可指定锚点用于衰减", () => {
    const p = createPointerTracker();
    expect(p.stats().hz).toBe(0);
    p.push(sample(0));
    expect(p.stats().hz).toBe(1);
    // 事件停止后，用当前时间做锚点会衰减到 0，而不是冻结在旧值。
    expect(p.stats(1200).hz).toBe(0);

    const q = createPointerTracker();
    for (let i = 0; i < 240; i++) q.push(sample(i * 10)); // 0..2390ms
    expect(q.stats().hz).toBe(101); // 1390..2390 含两端

    const r = createPointerTracker();
    for (let i = 0; i < 120; i++) r.push(sample((i * 1000) / 120)); // 一秒钟 120 个
    expect(r.stats().hz).toBe(120);
  });

  it("位移在缓冲样本上求和，clear 清空缓冲但保留累计事件数", () => {
    const p = createPointerTracker(4);
    for (let i = 0; i < 5; i++) p.push(sample(i, i + 1, -(i + 1))); // 最近 4 个：dx 2..5

    expect(p.stats().totalDx).toBe(2 + 3 + 4 + 5);
    expect(p.stats().totalDy).toBe(-(2 + 3 + 4 + 5));
    expect(p.stats().events).toBe(5);

    p.clear();
    expect(p.consume()).toEqual([]);
    expect(p.stats()).toEqual({ events: 5, hz: 0, totalDx: 0, totalDy: 0 });
  });
});
