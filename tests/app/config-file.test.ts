import { describe, expect, it } from "vitest";
import { importConfigFile, describeIssues, summarizeIssues } from "../../src/app/config-file";
import { createLogger, memorySink } from "../../src/app/logger";
import type { ConfigStore } from "../../src/app/config";
import type { ValidationIssue } from "../../src/model/types";

function configWith(issues: ValidationIssue[], onImport?: (text: string) => void): ConfigStore {
  const unused = async () => [];
  return {
    snapshot: () => ({ settings: {}, training: {} }) as never,
    subscribe: () => () => {},
    updateSettings: unused,
    updateTraining: unused,
    saveSection: unused,
    resetTraining: async () => [],
    exportJson: () => "{}",
    exportConfigV2: () => ({}) as never,
    applyConfigV2: async () => [],
    importJson: async (text) => {
      onImport?.(text);
      return issues;
    },
    dispose: () => {},
  };
}

describe("importConfigFile", () => {
  it("校验失败时返回页面提示文案与问题列表，不弹窗", async () => {
    const sink = memorySink();
    const log = createLogger(sink);
    const issues = [
      { path: "training.radiusPx", message: "必须是 2–40 的整数" },
      { path: "settings.dpi", message: "必须大于 0" },
    ];
    let seen = "";
    const result = await importConfigFile({ name: "aim-config.json", text: async () => '{"x":1}' },
      configWith(issues, (text) => { seen = text; }), log);

    expect(seen).toBe('{"x":1}');
    expect(result.ok).toBe(false);
    expect(result.issues).toBe(issues);
    expect(result.message).toContain("training.radiusPx：必须是 2–40 的整数");
    expect(result.message).toContain("settings.dpi：必须大于 0");
    expect(sink.entries).toEqual([
      { level: "warn", event: "config.import_rejected", detail: { file: "aim-config.json", count: 2,
        issues: describeIssues(issues) } },
    ]);
  });

  it("问题很多时只显示前三条，其余折成计数（完整清单仍进日志）", async () => {
    const sink = memorySink();
    const issues = Array.from({ length: 7 }, (_, i) => ({ path: `field${i}`, message: `错误${i}` }));
    const result = await importConfigFile({ name: "many.json", text: async () => "{}" },
      configWith(issues), createLogger(sink));

    expect(result.message).toBe("配置导入失败：field0：错误0；field1：错误1；field2：错误2；另有 4 项问题");
    expect(result.message).not.toContain("field6");
    expect(String(sink.entries[0]!.detail.issues)).toContain("field6：错误6");
    expect(summarizeIssues(issues.slice(0, 2))).toBe("field0：错误0；field1：错误1");
  });

  it("读取失败时给出可显示文案并记账为 error", async () => {
    const sink = memorySink();
    const log = createLogger(sink);
    const result = await importConfigFile({
      name: "broken.json",
      text: async () => { throw new Error("磁盘不可读"); },
    }, configWith([]), log);

    expect(result.ok).toBe(false);
    expect(result.message).toBe("读取配置文件失败，请重试");
    expect(sink.entries[0]).toMatchObject({ level: "error", event: "config.read_failed",
      detail: { file: "broken.json", error: "磁盘不可读" } });
  });

  it("导入成功后返回可显示的成功文案", async () => {
    const sink = memorySink();
    const result = await importConfigFile({ name: "ok.json", text: async () => "{}" },
      configWith([]), createLogger(sink));
    expect(result).toEqual({ ok: true, message: "已导入配置，旧素材仅在原浏览器中可用，本机曲库按引用读取", issues: [] });
    expect(sink.entries).toEqual([]);
  });
});
