const EPS = 1e-9;

/**
 * 节流到 hz 的采样门。首次调用立即到期，之后按 1000/hz 的网格对齐；
 * hz 为 0 时永不到期。一个间隔内多次调用最多只有一次返回 true。
 */
export function createSampler(hz: 0 | 60 | 120): { due(tMs: number): boolean; reset(): void } {
  const interval = hz === 0 ? Infinity : 1000 / hz;
  let next: number | null = null;

  return {
    due(tMs: number): boolean {
      if (hz === 0) return false;
      if (next === null) {
        next = tMs + interval;
        return true;
      }
      if (tMs + EPS < next) return false;
      // 跨过多个网格点时只发出一次，网格锚点保持不变。
      do {
        next += interval;
      } while (next <= tMs + EPS);
      return true;
    },
    reset(): void {
      next = null;
    },
  };
}
