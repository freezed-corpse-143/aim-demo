import type { ConfigV2, Preferences, RoundParams, Settings } from '../model/types';
import { defaultPreferences, defaultSettings, defaultTraining } from '../store/migrations';
import { applyConfigV2 as applyConfigToSnapshot, toConfigV2 } from './config-v2';
import type { ConfigSnapshot } from './config';

type AudioKey = keyof Settings['audio'];

interface SectionFields {
  settings?: (keyof Settings)[];
  audio?: AudioKey[];
  prefs?: (keyof Preferences)[];
  training?: (keyof RoundParams)[];
}

/* 设置分区（与 ui/screens/settings.ts 的导航顺序一致）。 */
export const SETTINGS_SECTIONS = [
  '基础', '配置文件', '训练脚本', '外观', '背景与音乐', '出靶与靶点', '音效', '数据与关于',
] as const;

const sections: SectionFields[] = [
  { settings: ['sensitivity', 'crosshairId'], audio: ['hitVolume'],
    prefs: ['rawInput', 'durationMode', 'rounds', 'musicRepeat', 'spawnScript', 'spawnParams', 'echoBoostDb', 'echoBoostMs'],
    training: ['durationSec', 'radiusPx', 'preset'] },
  {}, // 配置文件：重置/恢复在 main 中按 v2 配置处理
  { prefs: ['spawnScript', 'spawnParams'] },
  { settings: ['crosshairId', 'crosshairScale'],
    prefs: ['background', 'imageId', 'brightness', 'targetColor', 'hollow', 'marker', 'trail', 'trailMode', 'trailLengthPx', 'trailLengthMs'] },
  { audio: ['musicMuted'], prefs: ['musicId', 'musicName', 'musicVolume'] },
  { prefs: ['mode', 'intervalMs', 'beatStep', 'leadMs', 'aliveMode', 'aliveMs', 'aliveLimit'],
    training: ['areaW', 'areaH', 'refreshDelayMs'] },
  { settings: ['hitSoundPackId'], audio: ['masterVolume', 'muted', 'hitMuted'] },
  { settings: ['logSampleHz'], prefs: ['saveHistory', 'recordTraining'] },
];

function pick<T extends object>(from: T, keys: (keyof T)[] = []) {
  const patch: Partial<T> = {};
  for (const key of keys) patch[key] = from[key];
  return patch;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function normalizeSnapshot(snapshot: ConfigSnapshot): { settings: Settings; training: RoundParams; prefs: Preferences } {
  const settings = structuredClone(snapshot.settings);
  const prefs = { ...defaultPreferences(), ...(settings.preferences ?? {}) };
  settings.preferences = prefs;
  return { settings, training: structuredClone(snapshot.training), prefs };
}

/**
 * 设置页唯一草稿：基础表单、JSON 编辑器和各分区共用同一份完整副本。
 * 保存时只提交相对创建时快照真正改过的字段，避免覆盖其他标签页的无关修改。
 */
export class SettingsDraft {
  settings: Settings;
  training: RoundParams;
  preferences: Preferences;
  dirty = false;
  private baseSettings: Settings;
  private baseTraining: RoundParams;
  private basePrefs: Preferences;

  constructor(public section: number, snapshot: ConfigSnapshot) {
    const current = normalizeSnapshot(snapshot);
    this.settings = current.settings;
    this.preferences = current.prefs;
    this.training = current.training;
    const base = normalizeSnapshot(snapshot);
    this.baseSettings = base.settings;
    this.basePrefs = base.prefs;
    this.baseTraining = base.training;
  }

  reset() {
    const defaults = defaultSettings();
    if (this.section === 1) {
      // 配置文件分区恢复导出字段默认值，本地外观/校准/录制设置保持现状。
      this.loadConfig(toConfigV2(defaults, defaultTraining()));
      this.dirty = true;
      return;
    }
    const fields = sections[this.section] ?? {};
    if (fields.audio) Object.assign(this.settings.audio, pick(defaults.audio, fields.audio));
    Object.assign(this.settings, pick(defaults, fields.settings));
    Object.assign(this.preferences, pick(defaultPreferences(), fields.prefs));
    Object.assign(this.training, pick(defaultTraining(), fields.training));
    this.dirty = true;
  }

  /** 将 v2 配置字段写入草稿（不落库）；保留未导出的本地设置。 */
  loadConfig(config: ConfigV2) {
    const next = applyConfigToSnapshot(config, { settings: this.settings, training: this.training });
    this.settings = next.settings;
    this.preferences = this.settings.preferences!;
    this.training = next.training;
  }

  /** 将完整旧版快照载入草稿（导入预览用，不改变已保存配置）。 */
  loadSnapshot(snapshot: ConfigSnapshot) {
    const next = normalizeSnapshot(snapshot);
    this.settings = next.settings;
    this.preferences = next.prefs;
    this.training = next.training;
  }

  config(): ConfigV2 {
    return toConfigV2(this.settings, this.training);
  }

  changes(current: ConfigSnapshot) {
    const settings: Partial<Settings> = {};
    const base = this.baseSettings;
    const keys = new Set([
      ...Object.keys(this.settings),
      ...Object.keys(base),
    ]);
    for (const key of keys) {
      if (key === 'preferences' || key === 'audio') continue;
      const k = key as keyof Settings;
      if (!same(this.settings[k], base[k])) (settings as unknown as Record<string, unknown>)[key] = this.settings[k];
    }
    const audioPatch: Partial<Settings['audio']> = {};
    for (const key of Object.keys(this.settings.audio) as AudioKey[]) {
      if (!same(this.settings.audio[key], base.audio[key])) {
        (audioPatch as unknown as Record<string, unknown>)[key] = this.settings.audio[key];
      }
    }
    if (Object.keys(audioPatch).length > 0) settings.audio = audioPatch as Settings['audio'];

    const prefsPatch: Partial<Preferences> = {};
    const basePrefs = this.basePrefs;
    for (const key of Object.keys(this.preferences) as (keyof Preferences)[]) {
      if (!same(this.preferences[key], basePrefs[key])) {
        (prefsPatch as unknown as Record<string, unknown>)[key] = structuredClone(this.preferences[key]);
      }
    }
    if (Object.keys(prefsPatch).length > 0) settings.preferences = prefsPatch as Preferences;

    const training: Partial<RoundParams> = {};
    for (const key of Object.keys(this.training) as (keyof RoundParams)[]) {
      if (!same(this.training[key], this.baseTraining[key])) {
        (training as unknown as Record<string, unknown>)[key] = this.training[key];
      }
    }
    const shapeChanged = training.areaW !== undefined || training.areaH !== undefined
      || training.radiusPx !== undefined || training.refreshDelayMs !== undefined;
    const presetChanged = training.preset !== undefined;
    if (shapeChanged && !presetChanged && this.training.preset !== 'custom') {
      training.preset = 'custom';
    }
    return { settings, training };
  }
}
