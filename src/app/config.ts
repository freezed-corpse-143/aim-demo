import type { Logger, RoundParams, Settings, ValidationIssue } from "../model/types";
import { validateSettings } from "../model/validate";
import { defaultPreferences, defaultSettings, defaultTraining } from "../store/migrations";
import { createLogger, errorText } from "./logger";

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
  /** 恢复默认训练参数；失败返回页面可展示的问题，不改内存快照。 */
  resetTraining(): Promise<ValidationIssue[]>;
  exportJson(): string;
  importJson(text: string): Promise<ValidationIssue[]>;
  dispose(): void;
}

export const CONFIG_FILE_NAME = "aim-config.json";

function validateTraining(t: RoundParams): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const check = (ok: boolean, path: string, message: string): void => {
    if (!ok) issues.push({ path, message });
  };
  check(Number.isInteger(t.durationSec) && t.durationSec >= 10 && t.durationSec <= 300, "training.durationSec", "必须是 10–300 的整数");
  check(Number.isInteger(t.radiusPx) && t.radiusPx >= 2 && t.radiusPx <= 40, "training.radiusPx", "必须是 2–40 的整数");
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  check(finite(t.areaW) && t.areaW >= 0.2 && t.areaW <= 1, "training.areaW", "必须是 0.2–1");
  check(finite(t.areaH) && t.areaH >= 0.2 && t.areaH <= 1, "training.areaH", "必须是 0.2–1");
  check(Number.isInteger(t.refreshDelayMs) && t.refreshDelayMs >= 0 && t.refreshDelayMs <= 300, "training.refreshDelayMs", "必须是 0–300 的整数");
  check(["custom", "casual", "standard", "competitive"].includes(t.preset), "training.preset", "未知难度预设");
  return issues;
}

/** 一层浅合并 + audio 子对象深合并：UI 只改一个音量时不丢 muted。 */
function mergeSettings(current: Settings, patch: Partial<Settings>): Settings {
  return {
    ...current,
    ...patch,
    audio: { ...current.audio, ...(patch.audio ?? {}) },
  };
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * 旧配置缺新增字段时只补缺失项；已有值（包括显式 null）原样保留，
 * 交给 validateSettings 拒绝，不做无差别迁移。参数是本次 parsed 的临时对象。
 */
function withFieldDefaults(settings: Settings): Settings {
  const p = settings.preferences;
  if (p && typeof p === "object") {
    const d = defaultPreferences();
    if (p.trailMode === undefined) p.trailMode = d.trailMode;
    if (p.trailLengthPx === undefined) p.trailLengthPx = d.trailLengthPx;
    if (p.trailLengthMs === undefined) p.trailLengthMs = d.trailLengthMs;
    if (p.positionRadiusPx === undefined) p.positionRadiusPx = d.positionRadiusPx;
    if (p.positionThresholdPx === undefined) p.positionThresholdPx = d.positionThresholdPx;
    if (p.echoStrategy === undefined) p.echoStrategy = d.echoStrategy;
    if (p.echoBoostDb === undefined) p.echoBoostDb = d.echoBoostDb;
    if (p.echoBoostMs === undefined) p.echoBoostMs = d.echoBoostMs;
    if (p.recordTraining === undefined) p.recordTraining = d.recordTraining;
  }
  const audio = settings.audio as Partial<Settings["audio"]> | null | undefined;
  if (audio && typeof audio === "object" && audio.hitVolume === undefined) {
    audio.hitVolume = defaultSettings().audio.hitVolume;
  }
  return settings;
}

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
      const issues = [...validateSettings(settings), ...validateTraining(training)];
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
      return JSON.stringify({ schemaVersion: 1, settings: current.settings, training: current.training }, null, 2);
    },

    async importJson(text) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return [{ path: "$", message: "不是合法 JSON" }];
      }
      if (typeof parsed !== "object" || parsed === null) {
        return [{ path: "$", message: "顶层必须是对象" }];
      }
      const obj = parsed as { settings?: unknown; training?: unknown };
      const issues: ValidationIssue[] = [];
      const settings = typeof obj.settings === "object" && obj.settings !== null
        ? withFieldDefaults(obj.settings as Settings)
        : null;
      if (settings) issues.push(...validateSettings(settings));
      else issues.push({ path: "settings", message: "缺少 settings" });
      if (typeof obj.training !== "object" || obj.training === null) {
        issues.push({ path: "training", message: "缺少 training" });
      } else {
        issues.push(...validateTraining(obj.training as RoundParams));
      }
      if (issues.length > 0 || !settings) return issues;

      const training = obj.training as RoundParams;
      return store.saveSection(settings, training);
    },

    dispose() {
      off?.();
      listeners.clear();
    },
  };

  return store;
}
