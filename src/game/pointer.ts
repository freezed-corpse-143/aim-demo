import type { PointerSample, PointerTracker } from "../model/types";

const DEFAULT_MAX_SAMPLES = 240;
const HZ_WINDOW_MS = 1000;

export function createPointerTracker(maxSamples: number = DEFAULT_MAX_SAMPLES): PointerTracker {
  const buf: PointerSample[] = [];
  let events = 0;

  return {
    push(s: PointerSample): void {
      buf.push(s);
      events++;
      if (buf.length > maxSamples) buf.splice(0, buf.length - maxSamples);
    },
    clear(): void {
      buf.length = 0;
    },
    consume(): PointerSample[] {
      return buf.splice(0, buf.length);
    },
    stats(nowMs?: number): { events: number; hz: number; totalDx: number; totalDy: number } {
      let totalDx = 0;
      let totalDy = 0;
      let hz = 0;
      const n = buf.length;
      for (const s of buf) {
        totalDx += s.dx;
        totalDy += s.dy;
      }
      if (n >= 1) {
        // 窗口恰好 1000ms：以参考时刻为锚，事件停止后能自然衰减到 0。
        const newest = buf[n - 1].tMs;
        const ref = nowMs ?? newest;
        const age = ref - newest;
        if (age <= HZ_WINDOW_MS) {
          for (const s of buf) {
            const delta = ref - s.tMs;
            if (delta >= 0 && delta <= HZ_WINDOW_MS) hz++;
          }
        }
      }
      return { events, hz, totalDx, totalDy };
    },
  };
}
