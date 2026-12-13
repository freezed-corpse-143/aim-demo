import { describe, expect, it } from "vitest";
import { createLogger, errorText, memorySink, type LogSink } from "../../src/app/logger";

describe("createLogger", () => {
  it("把事件名与结构化细节交给注入的 sink", () => {
    const sink = memorySink();
    const log = createLogger(sink);
    log.warn("music.load_failed", { userChoice: true });
    log.error("data.clear_failed", { error: "QuotaExceededError" });
    expect(sink.entries).toEqual([
      { level: "warn", event: "music.load_failed", detail: { userChoice: true } },
      { level: "error", event: "data.clear_failed", detail: { error: "QuotaExceededError" } },
    ]);
  });

  it("sink 抛错不会打断调用方", () => {
    const broken: LogSink = {
      write() {
        throw new Error("控制台不可用");
      },
    };
    const log = createLogger(broken);
    expect(() => log.error("round.log_persist_failed")).not.toThrow();
  });

  it("memorySink 只保留最近 limit 条", () => {
    const sink = memorySink(2);
    const log = createLogger(sink);
    log.warn("a");
    log.warn("b");
    log.warn("c");
    expect(sink.entries.map((entry) => entry.event)).toEqual(["b", "c"]);
  });

  it("errorText 覆盖 Error、字符串与不可序列化对象", () => {
    expect(errorText(new Error("解码失败"))).toBe("解码失败");
    expect(errorText("配额不足")).toBe("配额不足");
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(errorText(circular)).toBe("[object Object]");
  });
});
