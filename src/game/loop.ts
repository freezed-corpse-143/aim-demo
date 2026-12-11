import type { Clock, Loop, LoopOptions } from "../model/types";

/**
 * 固定步长循环。
 *
 * 暂停策略：暂停时仍持续 rAF（每帧只调用 onRender(0, tMs)，不推进逻辑），
 * 并清空累加器、置空上一帧时间戳 —— 恢复后的第一帧 dt 从 0 开始，
 * 暂停期间的时间被丢弃，不会追帧。
 */
export function createLoop(clock: Clock, opts: LoopOptions): Loop {
  const { stepMs, maxCatchUpMs } = opts;
  let handle: number | null = null;
  let last: number | null = null;
  let acc = 0;
  let running = false;
  let paused = false;

  function schedule(): void {
    if (running && handle === null) handle = clock.requestFrame(frame);
  }

  function frame(tMs: number): void {
    handle = null;

    if (paused) {
      last = null;
      opts.onRender(0, tMs);
      schedule();
      return;
    }

    const dt = last === null ? 0 : Math.max(0, tMs - last);
    last = tMs;

    acc += dt;
    // 掉帧时丢弃超出上限的时间，避免追帧螺旋。
    if (acc > maxCatchUpMs) acc = maxCatchUpMs;

    while (acc >= stepMs) {
      opts.onStep(stepMs);
      acc -= stepMs;
    }

    opts.onRender(acc / stepMs, tMs);
    schedule();
  }

  return {
    start(): void {
      if (running) return;
      running = true;
      last = null;
      acc = 0;
      schedule();
    },
    stop(): void {
      if (!running) return;
      running = false;
      if (handle !== null) {
        const h = handle;
        handle = null;
        clock.cancelFrame(h);
      }
    },
    setPaused(p: boolean): void {
      if (p === paused) return;
      paused = p;
      if (p) {
        acc = 0;
        last = null;
      }
    },
    get running(): boolean {
      return running;
    },
    get paused(): boolean {
      return paused;
    },
  };
}
