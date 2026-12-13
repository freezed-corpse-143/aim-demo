/**
 * 会话的界面阶段状态机，独立于路由表：
 * idle → training ⇄ paused → result。
 * 路由 id 由 main 按阶段映射，app 层不认识 `#/playing` 这类地址。
 */
export type ScreenPhase = "idle" | "training" | "paused" | "result";

export type FlowEvent = "start" | "restart" | "pause" | "resume" | "finish" | "quit";

const NEXT: Record<ScreenPhase, Partial<Record<FlowEvent, ScreenPhase>>> = {
  idle: { start: "training", restart: "training" },
  training: { pause: "paused", restart: "training", finish: "result", quit: "idle" },
  paused: { resume: "training", restart: "training", quit: "idle" },
  result: { start: "training", restart: "training", quit: "idle" },
};

export interface Flow {
  phase(): ScreenPhase;
  /** 当前阶段不接受该事件时返回 false 且不改状态（如结算后再 pause）。 */
  send(event: FlowEvent): boolean;
  /** 地址栏深链等外部来源的对齐，不校验转移表。 */
  sync(phase: ScreenPhase): void;
  /** 只在阶段真正变化时通知。 */
  subscribe(fn: (phase: ScreenPhase) => void): () => void;
}

/** 退出本局会作废本局；取消时保持暂停，不推进阶段。 */
export function confirmQuit(
  ask: (message: string) => boolean = (message) => window.confirm(message),
): boolean {
  return ask("退出将作废本局，不写入历史。确定退出？");
}

export function createFlow(initial: ScreenPhase = "idle"): Flow {
  let phase = initial;
  const listeners = new Set<(phase: ScreenPhase) => void>();

  const move = (next: ScreenPhase): void => {
    if (next === phase) return;
    phase = next;
    for (const fn of listeners) fn(phase);
  };

  return {
    phase: () => phase,
    send: (event) => {
      const next = NEXT[phase][event];
      if (!next) return false;
      move(next);
      return true;
    },
    sync: (next) => move(next),
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
