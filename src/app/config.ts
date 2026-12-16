import type { ConfigV2, Logger, RoundParams, Settings, ValidationIssue } from "../model/types";
import { validateSettings } from "../model/validate";
import { defaultTraining } from "../store/migrations";
import { createLogger, errorText } from "./logger";
import {
  applyConfigV2 as applyConfigToSnapshot,
  formatConfigV2,
  parseConfigText,
  toConfigV2,
  validateConfigV2,
  validateTrainingParams,
} from "./config-v2";

/** 应用的完整可配置状态：设置 + 本局训练参数。 */
export interface ConfigSnapshot {
  settings: Settings;
  training: RoundParams;
}

/** 持久化后端；watch 用于跨标签页/外部文件变更后的热更新。 */
export interface ConfigSource {
  load(): Promise<ConfigSnapshot>;
  saveSettings(settings: Settings): Promise<void>;
  saveTraining(training: RoundParams): Promise<void>;
  watch?(onChange: () => void): () => void;
}

export interface ConfigStore {
  snapshot(): ConfigSnapshot;
  subscribe(fn: (snapshot: ConfigSnapshot) => void): () => void;
  updateSettings(patch: Partial<Settings>): Promise<ValidationIssue[]>;
  updateTraining(patch: Partial<RoundParams>): Promise<ValidationIssue[]>;
  saveSection(settings: Partial<Settings>, training: Partial<RoundParams>): Promise<ValidationIssue[]>;
  /** 校验并应用配置文件 v2；失败不覆盖当前设置。 */
  applyConfigV2(config: ConfigV2): Promise<ValidationIssue[]>;
  exportConfigV2(): ConfigV2;
  /** 恢复默认训练参数；失败返回页面可展示的问题，不改内存快照。 */
  resetTraining(): Promise<ValidationIssue[]>;
  exportJson(): string;
  /** 兼容旧调用：解析 v2 或旧 v0 并直接应用；UI 预览走 parseConfigText + applyConfigV2。 */
  importJson(text: string): Promise<ValidationIssue[]>;
  dispose(): void;
}

export const CONFIG_FILE_NAME = "aim-config.json";

/** 一层浅合并 + audio 子对象深合并：UI 只改一个音量时不丢 muted。 */
function mergeSettings(current: Settings, patch: Partial<Settings>): Settings {
  const preferences = patch.preferences || current.preferences
    ? { ...(current.preferences ?? {}), ...(patch.preferences ?? {}) }
    : current.preferences;
  return {
    ...current,
    ...patch,
    ...(preferences !== undefined ? { preferences } : {}),
    audio: { ...current.audio, ...(patch.audio ?? {}) },
  } as Settings;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export async function createConfigStore(src: ConfigSource, log: Logger = createLogger()): Promise<ConfigStore> {
  let current = await src.load();
  const listeners = new Set<(s: ConfigSnapshot) => void>();

  const emit = (): void => {
    for (const fn of listeners) fn(current);
  };

  const refresh = async (): Promise<void> => {
    const next = await src.load();
    if (same(next, current)) return;
    current = next;
    emit();
  };

  const off = src.watch?.(() => {
    void refresh().catch((error: unknown) => {
      log.warn("config.refresh_failed", { error: errorText(error) });
    });
  }) ?? null;

  const store: ConfigStore = {
    snapshot: () => current,

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    updateSettings: (patch) => store.saveSection(patch, {}),
    updateTraining: (patch) => store.saveSection({}, patch),

    async saveSection(patch, params) {
      const settings = mergeSettings(current.settings, patch);
      const training = { ...current.training, ...params };
      const issues = [...validateSettings(settings), ...validateTrainingParams(training)];
      if (issues.length) return issues;
      const changed = !same(settings, current.settings);
      let savedSettings = false;
      try {
        if (changed) {
          await src.saveSettings(settings);
          savedSettings = true;
        }
        if (!same(training, current.training)) await src.saveTraining(training);
      } catch (error) {
        log.warn("config.write_failed", { error: errorText(error), patch: Object.keys(patch) });
        if (savedSettings) {
          try { await src.saveSettings(current.settings); }
          catch (rollback) {
            log.error("config.rollback_failed", { error: errorText(rollback) });
            await refresh();
            return [{ path: "$", message: "部分设置写入失败，已重新读取本地配置" }];
          }
        }
        return [{ path: "$", message: "本地写入失败，请检查存储空间与权限" }];
      }
      current = { settings, training };
      emit();
      return [];
    },

    async applyConfigV2(config) {
      const checked = validateConfigV2(config);
      if ("issues" in checked) return checked.issues;
      const next = applyConfigToSnapshot(checked.config, current);
      return store.saveSection(next.settings, next.training);
    },

    exportConfigV2() {
      return toConfigV2(current.settings, current.training);
    },

    async resetTraining() {
      const defaults = defaultTraining();
      try {
        await src.saveTraining(defaults);
      } catch (error) {
        log.warn("config.reset_failed", { error: errorText(error) });
        return [{ path: "$", message: "恢复默认参数失败，请检查本地存储" }];
      }
      current = { ...current, training: defaults };
      emit();
      return [];
    },

    exportJson() {
      return formatConfigV2(store.exportConfigV2());
    },

    async importJson(text) {
      const parsed = parseConfigText(text);
      if (!parsed.ok || !parsed.config) return parsed.issues;
      if (parsed.legacy && parsed.snapshot) {
        return store.saveSection(parsed.snapshot.settings, parsed.snapshot.training);
      }
      return store.applyConfigV2(parsed.config);
    },

    dispose() {
      off?.();
      listeners.clear();
    },
  };

  return store;
}
