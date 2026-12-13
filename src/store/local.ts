/**
 * localStorage 持久化：设置、对局历史、准星/生成/命中特效预设、元信息。
 * 读取容错：缺失或损坏的 JSON 一律回落到默认值，绝不抛错。
 */

import type {
  CrosshairPreset,
  HitFx,
  HitSoundPack,
  Meta,
  MetaStore,
  PresetStore,
  Round,
  RoundParams,
  RoundStore,
  Settings,
  SettingsStore,
  SpawnerConfig,
  StorageLike,
  ValueStore,
} from "../model/types";
import { migrateRound, migrateSettings, migrateTraining } from "./migrations";

export const STORAGE_KEYS = {
  settings: "aim:v0:settings",
  training: "aim:v0:training",
  rounds: "aim:v0:rounds",
  meta: "aim:v0:meta",
  crosshairs: "aim:v0:crosshairs",
  spawners: "aim:v0:spawners",
  hitSounds: "aim:v0:hitsounds",
  hitFx: "aim:v0:hitfx",
} as const;

/** 对局历史封顶，超出时丢弃最旧（数组尾部）。 */
export const ROUND_CAP = 200;

/** 清除本应用元数据，不碰同源其它应用的键。 */
export function clearLocalData(storage: StorageLike): void {
  for (const key of Object.values(STORAGE_KEYS)) storage.removeItem(key);
}

function createValueStore<T>(
  storage: StorageLike,
  key: string,
  normalize: (raw: unknown) => T,
): ValueStore<T> {
  return {
    async load(): Promise<T> {
      return normalize(readJson(storage, key));
    },
    async save(value: T): Promise<void> {
      storage.setItem(key, JSON.stringify(value));
    },
  };
}

/** 读取并解析 JSON；缺失或损坏返回 undefined。 */
function readJson(storage: StorageLike, key: string): unknown {
  try {
    const raw = storage.getItem(key);
    return raw === null ? undefined : JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function writeJson(storage: StorageLike, key: string, value: unknown): void {
  try {
    storage.setItem(key, JSON.stringify(value));
  } catch {
    // ponytail: 配额/隐私模式写入失败不打断对局；容量上限 200 局 + 素材放 IndexedDB 已避免常态超限。
  }
}

function createSettingsStore(storage: StorageLike): SettingsStore {
  return {
    async load() {
      return migrateSettings(readJson(storage, STORAGE_KEYS.settings));
    },
    async save(s: Settings) {
      storage.setItem(STORAGE_KEYS.settings, JSON.stringify(s));
    },
  };
}

function createRoundStore(storage: StorageLike): RoundStore {
  const list = async (): Promise<Round[]> => {
    const raw = readJson(storage, STORAGE_KEYS.rounds);
    if (!Array.isArray(raw)) return [];
    const rounds: Round[] = [];
    for (const entry of raw) {
      const round = migrateRound(entry);
      if (round.id) rounds.push(round);
    }
    return rounds;
  };
  return {
    list,
    async add(r: Round) {
      // 新局在前；同 id 覆盖；超过封顶从尾部（最旧）丢弃。
      const rounds = (await list()).filter((x) => x.id !== r.id);
      rounds.unshift(r);
      writeJson(storage, STORAGE_KEYS.rounds, rounds.slice(0, ROUND_CAP));
    },
    async clear() {
      // 删除是用户明确请求的操作，写失败必须可见；普通对局写入仍保持容错。
      storage.setItem(STORAGE_KEYS.rounds, "[]");
    },
  };
}

function createPresetStore<T extends { id: string }>(
  storage: StorageLike,
  key: string,
): PresetStore<T> {
  const list = async (): Promise<T[]> => {
    const raw = readJson(storage, key);
    return Array.isArray(raw)
      ? (raw.filter((x) => {
          if (typeof x !== "object" || x === null || !("id" in x)) return false;
          return typeof x.id === "string";
        }) as T[])
      : [];
  };
  return {
    list,
    async put(item: T) {
      const items = await list();
      const index = items.findIndex((x) => x.id === item.id);
      if (index >= 0) items[index] = item;
      else items.push(item);
      writeJson(storage, key, items);
    },
    async remove(id: string) {
      writeJson(
        storage,
        key,
        (await list()).filter((x) => x.id !== id),
      );
    },
  };
}

function createMetaStore(storage: StorageLike): MetaStore {
  return {
    async load(): Promise<Meta | null> {
      const raw = readJson(storage, STORAGE_KEYS.meta);
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return null;
      }
      const rec = raw as Record<string, unknown>;
      return {
        schemaVersion: 1,
        installedAt: typeof rec.installedAt === "string" ? rec.installedAt : "",
        appVersion: typeof rec.appVersion === "string" ? rec.appVersion : "",
      };
    },
    async save(m: Meta) {
      writeJson(storage, STORAGE_KEYS.meta, m);
    },
  };
}

export interface LocalStore {
  settings: SettingsStore;
  training: ValueStore<RoundParams>;
  rounds: RoundStore;
  crosshairs: PresetStore<CrosshairPreset>;
  spawners: PresetStore<SpawnerConfig>;
  hitFx: PresetStore<HitFx>;
  hitSounds: PresetStore<HitSoundPack>;
  meta: MetaStore;
}

export function createLocalStore(storage: StorageLike): LocalStore {
  return {
    settings: createSettingsStore(storage),
    training: createValueStore(storage, STORAGE_KEYS.training, migrateTraining),
    rounds: createRoundStore(storage),
    crosshairs: createPresetStore<CrosshairPreset>(
      storage,
      STORAGE_KEYS.crosshairs,
    ),
    spawners: createPresetStore<SpawnerConfig>(
      storage,
      STORAGE_KEYS.spawners,
    ),
    hitFx: createPresetStore<HitFx>(storage, STORAGE_KEYS.hitFx),
    hitSounds: createPresetStore<HitSoundPack>(storage, STORAGE_KEYS.hitSounds),
    meta: createMetaStore(storage),
  };
}
