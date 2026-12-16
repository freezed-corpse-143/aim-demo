/**
 * localStorage 持久化：设置、对局历史、准星/生成/命中特效预设、元信息。
 * 读取容错：缺失或损坏的 JSON 一律回落到默认值，绝不抛错。
 *
 * 对局与预设按条独立键存放（集合键 + ':' + id），记录统一为 { order, value }，
 * 写入不再读改写整份集合，因此跨标签并发不会互相覆盖。旧集合数组只读参与合并；
 * 删除旧数组里的 id 用同 key 的 null 墓碑，避免重写数组与复活。
 */

import type {
  CrosshairPreset,
  HitFx,
  HitSoundPack,
  LocalScriptRecord,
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
import { localScriptRecord, migrateRound, migrateSettings, migrateTraining } from "./migrations";

export const STORAGE_KEYS = {
  settings: "aim:v0:settings",
  training: "aim:v0:training",
  rounds: "aim:v0:rounds",
  meta: "aim:v0:meta",
  crosshairs: "aim:v0:crosshairs",
  spawners: "aim:v0:spawners",
  hitSounds: "aim:v0:hitsounds",
  hitFx: "aim:v0:hitfx",
  localScript: "aim:v0:local-script",
} as const;

/** 对局历史封顶，超出时丢弃最旧。 */
export const ROUND_CAP = 200;

/** 删除旧集合数组中的 id 时写入的墓碑值；记录本身一定是对象。 */
const TOMBSTONE = "null";

/** 持久化写入序：毫秒时间戳优先，同毫秒严格递增且不回绕。 */
let lastOrder = 0;
function nextOrder(): number {
  lastOrder = Math.max(Date.now() * 1000, lastOrder + 1);
  return lastOrder;
}

/** 清除本应用声明的键与集合前缀，不碰同源其它应用的键。 */
export function clearLocalData(storage: StorageLike): void {
  for (const key of Object.values(STORAGE_KEYS)) {
    storage.removeItem(key);
    clearKeys(storage, `${key}:`);
  }
}

function recordKeys(storage: StorageLike, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key !== null && key.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function clearKeys(storage: StorageLike, prefix: string): void {
  for (const key of recordKeys(storage, prefix)) storage.removeItem(key);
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

/** 读取并解析 JSON；缺失或损坏返回 undefined，JSON null 原样返回（墓碑）。 */
function readJson(storage: StorageLike, key: string): unknown {
  const raw = storage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** 写失败必须冒泡：调用方要提示用户，不能把已丢失的数据当成功。 */
function writeRaw(storage: StorageLike, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch (error) {
    throw new Error("本地存储写入失败，请检查存储空间与权限", { cause: error });
  }
}

function writeJson(storage: StorageLike, key: string, value: unknown): void {
  writeRaw(storage, key, JSON.stringify(value));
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

/** 统一校验带 id 的记录/数组；round id 额外要求非空。 */
function withId<T extends { id: string }>(value: unknown, requireNonEmptyId: boolean): T | null {
  if (typeof value !== "object" || value === null || Array.isArray(value) || !("id" in value)) return null;
  if (typeof value.id !== "string" || (requireNonEmptyId && value.id === "")) return null;
  const item: T = value as T;
  return item;
}

function readArray<T extends { id: string }>(raw: unknown, requireNonEmptyId: boolean): T[] {
  if (!Array.isArray(raw)) return [];
  const items: T[] = [];
  for (const entry of raw) {
    const item = withId<T>(entry, requireNonEmptyId);
    if (item) items.push(item);
  }
  return items;
}

function storedOrder(raw: unknown): number | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw) || !("order" in raw)) return null;
  return typeof raw.order === "number" && Number.isFinite(raw.order) ? raw.order : null;
}

/**
 * 统一读取逐条记录，与旧数组按 id 合并（逐条记录优先）。
 * 键 id 必须与记录 value.id 一致，否则忽略该键，避免用错 id 淘汰别的键。
 * newestFirst 同时决定旧数组排序符号与最终排序方向。
 */
function readCollection<T extends { id: string }>(
  storage: StorageLike,
  key: string,
  legacy: T[],
  requireNonEmptyId: boolean,
  newestFirst: boolean,
): T[] {
  const prefix = `${key}:`;
  const overridden = new Set<string>();
  const entries: Array<{ order: number; value: T }> = [];

  for (const full of recordKeys(storage, prefix)) {
    const keyId = full.slice(prefix.length);
    const raw = readJson(storage, full);
    if (raw === undefined) continue;
    if (raw === null) {
      overridden.add(keyId);
      continue;
    }
    if (typeof raw !== "object" || Array.isArray(raw) || !("value" in raw)) continue;
    const value = withId<T>(raw.value, requireNonEmptyId);
    if (!value || value.id !== keyId) continue;
    entries.push({ order: storedOrder(raw) ?? 0, value });
    overridden.add(keyId);
  }

  legacy.forEach((value, index) => {
    if (overridden.has(value.id)) return;
    entries.push({ order: newestFirst ? -index : index, value });
  });
  entries.sort((a, b) => {
    const byOrder = newestFirst ? b.order - a.order : a.order - b.order;
    if (byOrder !== 0) return byOrder;
    const byId = a.value.id < b.value.id ? -1 : a.value.id > b.value.id ? 1 : 0;
    return newestFirst ? -byId : byId;
  });
  return entries.map((entry) => entry.value);
}

function trimRounds(storage: StorageLike, values: Round[], legacyIds: Set<string>): void {
  for (const round of values.slice(ROUND_CAP)) {
    const key = `${STORAGE_KEYS.rounds}:${round.id}`;
    // 墓碑只用于旧数组里仍存在的 id；普通逐条记录直接删键，不增长墓碑。
    if (legacyIds.has(round.id)) writeRaw(storage, key, TOMBSTONE);
    else storage.removeItem(key);
  }
}

function createRoundStore(storage: StorageLike): RoundStore {
  return {
    async list() {
      const legacy = readArray<Round>(readJson(storage, STORAGE_KEYS.rounds), true);
      // 并发写入可能让存储短暂超过上限；list 始终逻辑封顶。
      return readCollection<Round>(storage, STORAGE_KEYS.rounds, legacy, true, true)
        .slice(0, ROUND_CAP)
        .map(migrateRound);
    },
    async add(r: Round) {
      writeJson(storage, `${STORAGE_KEYS.rounds}:${r.id}`, { order: nextOrder(), value: r });
      const legacy = readArray<Round>(readJson(storage, STORAGE_KEYS.rounds), true);
      // 键数 ≤ 上限时不可能需要淘汰，不逐条解析已有记录。
      if (legacy.length + recordKeys(storage, `${STORAGE_KEYS.rounds}:`).length <= ROUND_CAP) return;
      const values = readCollection<Round>(storage, STORAGE_KEYS.rounds, legacy, true, true);
      trimRounds(storage, values, new Set(legacy.map((round) => round.id)));
    },
    async clear() {
      storage.removeItem(STORAGE_KEYS.rounds);
      clearKeys(storage, `${STORAGE_KEYS.rounds}:`);
    },
  };
}

function createPresetStore<T extends { id: string }>(
  storage: StorageLike,
  key: string,
): PresetStore<T> {
  return {
    async list() {
      return readCollection<T>(storage, key, readArray<T>(readJson(storage, key), false), false, false);
    },
    async put(item: T) {
      const full = `${key}:${item.id}`;
      const order = storedOrder(readJson(storage, full)) ?? legacyPresetIndex<T>(storage, key, item.id) ?? nextOrder();
      writeJson(storage, full, { order, value: item });
    },
    async remove(id: string) {
      const full = `${key}:${id}`;
      // 墓碑只用于旧数组含该 id 的情况，普通删除直接删键。
      if (legacyPresetIndex<T>(storage, key, id) !== null) writeRaw(storage, full, TOMBSTONE);
      else storage.removeItem(full);
    },
  };
}

function legacyPresetIndex<T extends { id: string }>(
  storage: StorageLike,
  key: string,
  id: string,
): number | null {
  const index = readArray<T>(readJson(storage, key), false).findIndex((item) => item.id === id);
  return index >= 0 ? index : null;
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
  /** 单独保存、经用户明确同意的本地 Lua 脚本；不进入导出配置或日志。 */
  localScript: ValueStore<LocalScriptRecord | null>;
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
    localScript: createValueStore(storage, STORAGE_KEYS.localScript, localScriptRecord),
  };
}
