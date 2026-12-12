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

/** 当前最大的插入序号（0 = 空库）。索引的 getAllKeys 返回主键，取序号必须走游标 key。 */
function lastSeq(index: IDBIndex): Promise<number> {
  return new Promise((resolve, reject) => {
    const cursor = index.openKeyCursor(null, "prev");
    cursor.onsuccess = () => {
      resolve(cursor.result ? Number(cursor.result.key) : 0);
    };
    cursor.onerror = () => reject(cursor.error);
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
      // 先只读取序号，再开写事务：await 之后原事务已提交，
      // 继续在同一事务里 put 会在真实 Chromium 抛 TransactionInactiveError。
      const read = db.transaction(STORE_LOGS, "readonly");
      const last = await lastSeq(read.objectStore(STORE_LOGS).index(LOG_SEQ_INDEX));
      const tx = db.transaction(STORE_LOGS, "readwrite");
      tx.objectStore(STORE_LOGS).put({ roundId, buf, seq: last + 1 } satisfies LogRecord);
      await done(tx);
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
      // 同上：先读后写，避免跨事务等待后的失效写。
      const read = db.transaction(STORE_LOGS, "readonly");
      const keys = await request<IDBValidKey[]>(
        read.objectStore(STORE_LOGS).index(LOG_SEQ_INDEX).getAllKeys(),
      );
      const removed = Math.max(0, keys.length - n);
      if (removed === 0) return 0;
      const tx = db.transaction(STORE_LOGS, "readwrite");
      const store = tx.objectStore(STORE_LOGS);
      for (const key of keys.slice(0, removed)) store.delete(key);
      await done(tx);
      return removed;
    },
  };
}
