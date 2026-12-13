import type { LogDetail, Logger } from "../model/types";

/** 日志落点；测试注入内存实现，生产写控制台。 */
export interface LogSink {
  write(level: "warn" | "error", event: string, detail: LogDetail): void;
}

const consoleSink: LogSink = {
  write(level, event, detail) {
    const line = `[aim] ${level} ${event}`;
    const args: unknown[] = Object.keys(detail).length > 0 ? [line, detail] : [line];
    if (level === "error") console.error(...args);
    else console.warn(...args);
  },
};

/** 把异常转成可读字符串；日志里不带堆栈，避免把整棵调用栈刷进控制台。 */
export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

/**
 * 日志绝不能反过来打断主流程：控制台被禁用或 sink 抛错都吞掉，
 * 调用方拿到的是永远不抛的同签名函数。
 */
export function createLogger(sink: LogSink = consoleSink): Logger {
  const emit = (level: "warn" | "error", event: string, detail: LogDetail = {}): void => {
    try {
      sink.write(level, event, detail);
    } catch {
      // 丢掉这一条，比让训练流程崩掉划算。
    }
  };
  return {
    warn: (event, detail) => emit("warn", event, detail),
    error: (event, detail) => emit("error", event, detail),
  };
}

/** 测试与脚本用：把最近的日志留在内存里。 */
export function memorySink(limit = 50): LogSink & { entries: Array<{ level: string; event: string; detail: LogDetail }> } {
  const entries: Array<{ level: string; event: string; detail: LogDetail }> = [];
  return {
    entries,
    write(level, event, detail) {
      entries.push({ level, event, detail });
      if (entries.length > limit) entries.shift();
    },
  };
}
