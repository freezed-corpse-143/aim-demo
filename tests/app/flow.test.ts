import { describe, expect, it } from "vitest";
import { confirmQuit, createFlow, type FlowEvent, type ScreenPhase } from "../../src/app/flow";

describe("createFlow", () => {
  it("按 idle → training ⇄ paused → result 推进", () => {
    const flow = createFlow();
    expect(flow.phase()).toBe("idle");
    expect(flow.send("start")).toBe(true);
    expect(flow.phase()).toBe("training");
    expect(flow.send("pause")).toBe(true);
    expect(flow.phase()).toBe("paused");
    expect(flow.send("resume")).toBe(true);
    expect(flow.phase()).toBe("training");
    expect(flow.send("finish")).toBe(true);
    expect(flow.phase()).toBe("result");
    expect(flow.send("quit")).toBe(true);
    expect(flow.phase()).toBe("idle");
  });

  it("拒绝当前阶段无意义的事件，且不改状态", () => {
    const rejected: Array<[ScreenPhase, FlowEvent]> = [
      ["idle", "pause"], ["idle", "resume"], ["idle", "finish"],
      ["training", "resume"], ["paused", "pause"], ["paused", "finish"],
      ["result", "pause"], ["result", "resume"], ["result", "finish"],
    ];
    for (const [phase, event] of rejected) {
      const flow = createFlow(phase);
      expect(flow.send(event), `${phase} + ${event}`).toBe(false);
      expect(flow.phase()).toBe(phase);
    }
  });

  it("restart 从任意阶段回到训练", () => {
    for (const phase of ["idle", "training", "paused", "result"] as const) {
      const flow = createFlow(phase);
      expect(flow.send("restart"), phase).toBe(true);
      expect(flow.phase()).toBe("training");
    }
  });

  it("sync 用于地址栏深链对齐，且只在变化时通知", () => {
    const flow = createFlow();
    const seen: ScreenPhase[] = [];
    flow.subscribe((phase) => seen.push(phase));
    flow.sync("paused");
    flow.sync("paused");
    flow.send("resume");
    flow.sync("result");
    expect(seen).toEqual(["paused", "training", "result"]);
  });

  it("退出本局需确认，取消时保持暂停", () => {
    const flow = createFlow();
    flow.send("start");
    flow.send("pause");
    const asked: string[] = [];
    const attempt = (accept: boolean): boolean =>
      confirmQuit((message) => { asked.push(message); return accept; }) && flow.send("quit");
    expect(attempt(false)).toBe(false);
    expect(flow.phase()).toBe("paused");
    expect(asked[0]).toContain("退出将作废本局，不写入历史");
    expect(attempt(true)).toBe(true);
    expect(flow.phase()).toBe("idle");
  });

  it("取消订阅后不再收到通知", () => {
    const flow = createFlow();
    const seen: ScreenPhase[] = [];
    const off = flow.subscribe((phase) => seen.push(phase));
    flow.send("start");
    off();
    flow.send("quit");
    expect(seen).toEqual(["training"]);
  });
});
