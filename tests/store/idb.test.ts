import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import {
  createAssetStore,
  createLogStore,
  clearBinaryData,
  openDb,
  STORE_ASSETS,
  STORE_LOGS,
} from "../../src/store/idb";

// 每个测试用独立的 fake 实例，互相看不到对方创建的数据库。
const freshDb = () => openDb(new IDBFactory());

const bytes = (buf: ArrayBuffer) => Array.from(new Uint8Array(buf));

describe("idb · openDb", () => {
  it("creates the assets and logs stores", async () => {
    const db = await freshDb();
    expect(db.objectStoreNames.contains(STORE_ASSETS)).toBe(true);
    expect(db.objectStoreNames.contains(STORE_LOGS)).toBe(true);
    const tx = db.transaction(STORE_LOGS, "readonly");
    expect(tx.objectStore(STORE_LOGS).keyPath).toBe("roundId");
    expect(Array.from(tx.objectStore(STORE_LOGS).indexNames)).toContain("seq");
  });
});

describe("idb · full reset", () => {
  it("deletes assets and logs in one transaction", async () => {
    const db = await freshDb();
    const assets = createAssetStore(db);
    const logs = createLogStore(db);
    await assets.put("sound", new Blob(["sound"], { type: "audio/wav" }));
    await logs.put("round", new Uint8Array([1]).buffer);
    await clearBinaryData(db);
    expect(await assets.get("sound")).toBeNull();
    expect(await logs.get("round")).toBeNull();
  });
});

describe("idb · assets", () => {
  it("round-trips a blob and removes it", async () => {
    const db = await freshDb();
    const assets = createAssetStore(db);
    const blob = new Blob(["hit-sound"], { type: "audio/wav" });
    await assets.put("a1", blob);
    const loaded = await assets.get("a1");
    expect(loaded).toBeInstanceOf(Blob);
    expect(loaded?.type).toBe("audio/wav");
    expect(await loaded?.text()).toBe("hit-sound");

    await assets.remove("a1");
    expect(await assets.get("a1")).toBeNull();
  });

  it("returns null for a missing asset", async () => {
    const db = await freshDb();
    expect(await createAssetStore(db).get("nope")).toBeNull();
  });
});

describe("idb · logs", () => {
  it("round-trips an ArrayBuffer", async () => {
    const db = await freshDb();
    const logs = createLogStore(db);
    const buf = new Uint8Array([1, 2, 3, 4]).buffer;
    await logs.put("r1", buf);
    expect(bytes((await logs.get("r1"))!)).toEqual([1, 2, 3, 4]);
    expect(bytes((await logs.get("r1"))!)).toEqual(bytes(buf));
  });

  it("returns null for a missing log", async () => {
    const db = await freshDb();
    expect(await createLogStore(db).get("nope")).toBeNull();
  });

  it("prunes oldest entries by insertion order", async () => {
    const db = await freshDb();
    const logs = createLogStore(db);
    for (let i = 0; i < 5; i++) {
      await logs.put(`r${i}`, new Uint8Array([i]).buffer);
    }
    expect(await logs.prune(2)).toBe(3);
    expect(await logs.get("r0")).toBeNull();
    expect(await logs.get("r1")).toBeNull();
    expect(await logs.get("r2")).toBeNull();
    expect(bytes((await logs.get("r3"))!)).toEqual([3]);
    expect(bytes((await logs.get("r4"))!)).toEqual([4]);
  });

  it("prunes nothing while under the limit", async () => {
    const db = await freshDb();
    const logs = createLogStore(db);
    await logs.put("r1", new ArrayBuffer(4));
    expect(await logs.prune(50)).toBe(0);
    expect(await logs.get("r1")).not.toBeNull();
  });

  it("overwrites the same roundId instead of duplicating", async () => {
    const db = await freshDb();
    const logs = createLogStore(db);
    await logs.put("r1", new Uint8Array([1]).buffer);
    await logs.put("r1", new Uint8Array([9]).buffer);
    expect(bytes((await logs.get("r1"))!)).toEqual([9]);
    expect(await logs.prune(0)).toBe(1);
  });

  it("两个独立连接并发写时分配不同的 seq", async () => {
    const factory = new IDBFactory();
    const [dbA, dbB] = await Promise.all([openDb(factory), openDb(factory)]);
    const a = createLogStore(dbA);
    const b = createLogStore(dbB);
    await Promise.all([
      a.put("r1", new Uint8Array([1]).buffer),
      b.put("r2", new Uint8Array([2]).buffer),
    ]);
    expect(await a.get("r1")).not.toBeNull();
    expect(await a.get("r2")).not.toBeNull();
    expect(await a.prune(1)).toBe(1);
    expect(await a.get("r1")).toBeNull();
    expect(await a.get("r2")).not.toBeNull();
  });

  it("独立连接并发 prune 时保留新写入的记录", async () => {
    const factory = new IDBFactory();
    const [dbA, dbB] = await Promise.all([openDb(factory), openDb(factory)]);
    const a = createLogStore(dbA);
    const b = createLogStore(dbB);
    for (let i = 0; i < 3; i++) await a.put(`old${i}`, new Uint8Array([i]).buffer);
    await Promise.all([b.put("new", new Uint8Array([9]).buffer), a.prune(2)]);
    expect(await a.get("new")).not.toBeNull();
  });
});
