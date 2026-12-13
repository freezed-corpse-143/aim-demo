import type { Logger, ValidationIssue } from "../model/types";
import type { ConfigStore } from "./config";
import { errorText } from "./logger";

export interface ConfigFile {
  name: string;
  text(): Promise<string>;
}

export interface ConfigImport {
  ok: boolean;
  /** 直接显示在设置页的文案；不再用阻塞弹窗。 */
  message: string;
  issues: ValidationIssue[];
}

export function describeIssues(issues: ValidationIssue[]): string {
  return issues.map((issue) => `${issue.path}：${issue.message}`).join("；");
}

/** 页面提示区只放前几条，剩下的进日志：整份问题清单会把设置页挤满。 */
export function summarizeIssues(issues: ValidationIssue[], limit = 3): string {
  const shown = issues.slice(0, limit).map((issue) => `${issue.path}：${issue.message}`);
  const rest = issues.length - shown.length;
  return `${shown.join("；")}${rest > 0 ? `；另有 ${rest} 项问题` : ""}`;
}

/**
 * 导入配置文件：失败只返回文案与问题列表，由调用方写进设置页提示区。
 * 读文件失败与校验失败分开记账，前者是 IO 问题，后者是用户内容问题。
 */
export async function importConfigFile(
  file: ConfigFile,
  config: ConfigStore,
  log: Logger,
): Promise<ConfigImport> {
  let text: string;
  try {
    text = await file.text();
  } catch (error) {
    log.error("config.read_failed", { file: file.name, error: errorText(error) });
    return { ok: false, message: "读取配置文件失败，请重试", issues: [] };
  }
  const issues = await config.importJson(text);
  if (issues.length > 0) {
    log.warn("config.import_rejected", { file: file.name, count: issues.length, issues: describeIssues(issues) });
    return { ok: false, message: `配置导入失败：${summarizeIssues(issues)}`, issues };
  }
  return {
    ok: true,
    message: "已导入配置，旧素材仅在原浏览器中可用，本机曲库按引用读取",
    issues: [],
  };
}
