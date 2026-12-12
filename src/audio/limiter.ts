/** 命中音声部闸门：限重触发、限同时发声数。纯逻辑，不碰任何音频/DOM API。 */

export interface VoiceLimiterOptions {
  /** 同时活跃的最大声部数。 */
  polyphony: number;
  /** 两次成功触发的最小间隔 ms；小于该值拒绝。 */
  retriggerMs: number;
}

export type AcquireResult =
  | { ok: true; id: string; stealId: string | null }
  | { ok: false; reason: "retrigger" | "full" };

export interface VoiceLimiter {
  /** tMs 为局内 ms；只在成功分配时刷新重触发时刻。 */
  acquire(tMs: number): AcquireResult;
  release(id: string): void;
  active(): number;
  reset(): void;
}

export function createVoiceLimiter({ polyphony, retriggerMs }: VoiceLimiterOptions): VoiceLimiter {
  const voices = new Set<string>();
  let seq = 0;
  let lastMs: number | null = null;

  return {
    acquire(tMs) {
      if (lastMs !== null && tMs - lastMs < retriggerMs) {
        return { ok: false, reason: "retrigger" };
      }
      if (voices.size >= polyphony) {
        return { ok: false, reason: "full" };
      }
      lastMs = tMs;
      const id = `v${++seq}`;
      voices.add(id);
      // stealId 留给会自行抢占的限流策略；本实现满员即拒绝，由调用方决定抢谁。
      return { ok: true, id, stealId: null };
    },
    release(id) {
      voices.delete(id);
    },
    active() {
      return voices.size;
    },
    reset() {
      voices.clear();
      lastMs = null;
    },
  };
}
