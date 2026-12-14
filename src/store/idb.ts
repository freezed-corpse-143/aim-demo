/**
 * IndexedDB 持久化：二进制素材（assets）与行为采样日志（logs）。
 *
 * 排序方案：logs 的 keyPath 是 roundId（业务键，写入方总是提供），内联键存在的
 * 对象库不会推进 autoIncrement 键生成器，因此额外维护一个唯一索引 `seq`：
 * 每次 put 取当前最大 seq + 1。prune 按 seq 升序删除最旧的记录。
 */

import type { AssetStore, LogStore } from "../model/types";

const DB_NAME = "aim-v0";
const DB_VERSION = 1;

export const STORE_ASSETS = "assets";
export const STORE_LOGS = "logs";
/** logs 的插入顺序索引（单调递增）。 */
export const LOG_SEQ_INDEX = "seq";

interface LogRecord {
  roundId: string;
  buf: ArrayBuffer;
  seq: number;
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export function openDb(
  factory: IDBFactory = globalThis.indexedDB,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        db.createObjectStore(STORE_ASSETS, { keyPath: "id" });
      }
      if (!db.objectStoreNames.contains(STORE_LOGS)) {
        const logs = db.createObjectStore(STORE_LOGS, { keyPath: "roundId" });
        logs.createIndex(LOG_SEQ_INDEX, "seq", { unique: true });
      }
    };
    req.onsuccess = () => {
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB 升级被其他标签页阻塞"));
  });
}

/** 一次事务清空素材与日志；失败则由调用方保留本地元数据并提示。 */
export async function clearBinaryData(db: IDBDatabase): Promise<void> {
  const tx = db.transaction([STORE_ASSETS, STORE_LOGS], "readwrite");
  tx.objectStore(STORE_ASSETS).clear();
  tx.objectStore(STORE_LOGS).clear();
  await done(tx);
}

export function createAssetStore(db: IDBDatabase): AssetStore {
  return {
    async put(id: string, blob: Blob) {
      const tx = db.transaction(STORE_ASSETS, "readwrite");
      tx.objectStore(STORE_ASSETS).put({ id, blob });
      await done(tx);
    },
    async get(id: string): Promise<Blob | null> {
      const tx = db.transaction(STORE_ASSETS, "readonly");
      const rec = await request<{ id: string; blob: Blob } | undefined>(
        tx.objectStore(STORE_ASSETS).get(id),
      );
      await done(tx);
      return rec ? rec.blob : null;
    },
    async remove(id: string) {
      const tx = db.transaction(STORE_ASSETS, "readwrite");
      tx.objectStore(STORE_ASSETS).delete(id);
      await done(tx);
    },
  };
}

export function createLogStore(db: IDBDatabase): LogStore {
  return {
    async put(roundId: string, buf: ArrayBuffer): Promise<void> {
      // 读最大 seq 与写入必须在同一 readwrite 事务内：跨事务先读后写会让并发 put
      // 读到同一个 last，撞 seq 唯一索引。游标 onsuccess 里同步发起 put，事务保持活跃。
      const tx = db.transaction(STORE_LOGS, "readwrite");
      const completed = done(tx);
      // 游标 onsuccess 内同步 put，事务保持活跃；请求失败由 done 的 abort/error 传播。
      const cursor = tx.objectStore(STORE_LOGS).index(LOG_SEQ_INDEX).openKeyCursor(null, "prev");
      cursor.onsuccess = () => {
        const last = cursor.result ? Number(cursor.result.key) : 0;
        tx.objectStore(STORE_LOGS).put({ roundId, buf, seq: last + 1 } satisfies LogRecord);
      };
      await completed;
    },

    async get(roundId: string): Promise<ArrayBuffer | null> {
      const tx = db.transaction(STORE_LOGS, "readonly");
      const rec = await request<LogRecord | undefined>(
        tx.objectStore(STORE_LOGS).get(roundId),
      );
      await done(tx);
      return rec ? rec.buf : null;
    },

    async prune(keep: number): Promise<number> {
      const n = keep > 0 ? Math.floor(keep) : 0;
      // key 快照与删除同事务，避免与并发 put 的 seq 分配交错。
      const tx = db.transaction(STORE_LOGS, "readwrite");
      const completed = done(tx);
      const keysRequest = tx.objectStore(STORE_LOGS).index(LOG_SEQ_INDEX).getAllKeys();
      let removed = 0;
      keysRequest.onsuccess = () => {
        const keys = keysRequest.result;
        removed = Math.max(0, keys.length - n);
        const store = tx.objectStore(STORE_LOGS);
        for (let i = 0; i < removed; i++) store.delete(keys[i]);
      };
      await completed;
      return removed;
    },
  };
}
