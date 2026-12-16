import { describe, expect, it } from "vitest";
import { createLogRecorder, encodeRoundLog, snapshotLogSettings } from "../../src/app/log";
import { buildLogExportZip, collectLogExport, exportStatusLabel } from "../../src/app/log-export";
import { spawnerFromParams } from "../../src/app/round";
import type { LogStore, Round } from "../../src/model/types";
import { defaultSettings, defaultTraining } from "../../src/store/migrations";

function v2Buffer(roundId: string): ArrayBuffer {
  const training = defaultTraining();
  const spawner = spawnerFromParams(training, 7);
  const rec = createLogRecorder(60, {
    runId: "run-export",
    canvas: { width: 800, height: 600, dpr: 1 },
    seed: 7,
    config: {
      settings: snapshotLogSettings(defaultSettings()),
      training,
      spawner,
      durationMs: 1000,
      countdownMs: 0,
    },
    specs: spawner.targets,
  });
  rec.sample(0, 0.5, 0.5, 0);
  rec.sample(16.7, 0.5, 0.5, 0);
  return encodeRoundLog({ ...rec.finish({ durationMs: 1000, inputHz: 60 }), roundId });
}

const V1_FIXTURE =
  "CAIAAHsic2NoZW1hVmVyc2lvbiI6MSwicm91bmRJZCI6InYxLXJvdW5kIiwic2FtcGxlSHoiOjYwLCJpbnB1dEh6IjoxMDgsImR1cmF0aW9uTXMiOjEwMDAsImRyb3BwZWQiOjIsIm4iOjMsImV2ZW50cyI6W3sidCI6MCwidHlwZSI6InNwYXduIiwidGFyZ2V0SWQiOiJ0MSIsIngiOjAuMjUsInkiOjAuNX0seyJ0IjoxNi43LCJ0eXBlIjoiY2xpY2siLCJ4IjowLjUsInkiOjAuNSwibWV0YSI6eyJoaXQiOjF9fSx7InQiOjE2LjcsInR5cGUiOiJoaXQiLCJ0YXJnZXRJZCI6InQxIiwieCI6MC41LCJ5IjowLjUsInJ0TXMiOjEyMCwibWV0YSI6eyJhdWRpbyI6ImVjaG8iLCJnYWluIjowLjI0LCJiZWF0TXMiOjUwMCwiY2hvc2VuVHlwZSI6InN0cm9uZyIsInN5bmNEcmlmdE1zIjoxLjV9fSx7InQiOjEwMCwidHlwZSI6ImhpdCIsInRhcmdldElkIjoidDEiLCJtZXRhIjp7ImF1ZGlvIjoiYm9vc3QiLCJnYWluIjowLjcyLCJib29zdCI6MS41LCJib29zdERiIjo2LCJkdXJhdGlvbk1zIjoxNTAsImJvb3N0Q2xpcHBlZCI6MH19XX0AAAAAEQAAAPoAAABRACAD+/+iAEAGBwD//8AD/////+AG//8AAwAAAgQ=";

function v1Buffer(): ArrayBuffer {
  const raw = atob(V1_FIXTURE);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes.buffer;
}

function round(id: string, logId: string | null): Round {
  return { id, startedAt: "2026-12-16T10:00:00.000Z", logId } as Round;
}

function memoryLogs(map: Map<string, ArrayBuffer>): LogStore {
  return {
    get: async (id) => map.get(id) ?? null,
    put: async (id, buf) => { map.set(id, buf); },
    prune: async (keep) => {
      let removed = 0;
      for (const key of [...map.keys()]) {
        if (map.size <= keep) break;
        map.delete(key);
        removed++;
      }
      return removed;
    },
  };
}

function readZip(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let eocd = -1;
  for (let i = zip.byteLength - 22; i >= 0; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  expect(eocd).toBeGreaterThanOrEqual(0);
  const count = view.getUint16(eocd + 10, true);
  const cdSize = view.getUint32(eocd + 12, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const files = new Map<string, Uint8Array>();
  let offset = cdOffset;
  for (let i = 0; i < count; i++) {
    expect(view.getUint32(offset, true)).toBe(0x02014b50);
    const method = view.getUint16(offset + 10, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(zip.subarray(offset + 46, offset + 46 + nameLen));
    expect(method).toBe(0);
    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const size = view.getUint32(offset + 24, true);
    files.set(name, zip.subarray(dataStart, dataStart + size));
    offset += 46 + nameLen + extraLen + commentLen;
  }
  expect(offset - cdOffset).toBe(cdSize);
  return files;
}

describe("collectLogExport / buildLogExportZip", () => {
  it("按历史枚举有效、V1、缺失与损坏，并生成可独立解析的 ZIP", async () => {
    const map = new Map<string, ArrayBuffer>([
      ["r1", v2Buffer("r1")],
      ["v1-round", v1Buffer()],
      ["r-bad", new Uint8Array([1, 2, 3, 4, 5]).buffer],
      ["r-mismatch", v2Buffer("other-round")],
    ]);
    const rounds = [
      round("r1", "r1"),
      round("v1-round", "v1-round"),
      round("r-bad", "r-bad"),
      round("r-mismatch", "r-mismatch"),
      round("r-missing", "r-missing"),
      round("r-disabled", null),
    ];
    const summary = await collectLogExport(rounds, memoryLogs(map));
    expect(summary).toMatchObject({
      totalRounds: 6, exported: 2, missing: 2, corrupt: 2, legacyV1: 1, currentV2: 1,
    });
    expect(summary.entries.map((entry) => entry.status)).toEqual([
      "exported", "exported", "corrupt", "corrupt", "missing", "missing",
    ]);
    expect(summary.entries[2]?.reason).toContain("校验失败");
    expect(summary.entries[3]?.reason).toContain("roundId");
    expect(summary.entries[4]?.reason).toContain("留存上限");
    expect(summary.entries[5]?.reason).toContain("未记录");
    expect(exportStatusLabel(summary)).toContain("已导出 2 个有效日志");
    expect(exportStatusLabel(summary)).toContain("缺失 2");
    expect(exportStatusLabel(summary)).toContain("损坏 2");
    expect(exportStatusLabel(summary)).toContain("留存上限");

    const zip = buildLogExportZip(summary, new Date("2026-12-16T12:00:00.000Z"));
    const files = readZip(zip);
    expect([...files.keys()].sort()).toEqual(["manifest.json", "r1.aimlog", "v1-round.aimlog"]);
    expect(files.get("r1.aimlog")).toEqual(new Uint8Array(map.get("r1")!));
    expect(files.get("v1-round.aimlog")).toEqual(new Uint8Array(map.get("v1-round")!));
    const manifest = JSON.parse(new TextDecoder().decode(files.get("manifest.json"))) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      exportedAt: "2026-12-16T12:00:00.000Z",
      scope: "all-history-rounds",
      retention: { logLimit: 50 },
      totals: { rounds: 6, exported: 2, missing: 2, corrupt: 2, legacyV1: 1, currentV2: 1 },
    });
    const manifestRounds = (manifest.rounds as Array<{ roundId: string; status: string; formatVersion: number | null }>);
    expect(manifestRounds.map((entry) => [entry.roundId, entry.status, entry.formatVersion])).toEqual([
      ["r1", "exported", 2],
      ["v1-round", "exported", 1],
      ["r-bad", "corrupt", null],
      ["r-mismatch", "corrupt", null],
      ["r-missing", "missing", null],
      ["r-disabled", "missing", null],
    ]);
  });

  it("缺失日志存储时全部标为缺失，且清洗后的文件名不冲突", async () => {
    const empty = await collectLogExport([round("r1", "r1")], null);
    expect(empty).toMatchObject({ totalRounds: 1, exported: 0, missing: 1 });
    expect(empty.entries[0]?.reason).toContain("存储不可用");

    const map = new Map<string, ArrayBuffer>([
      ["a/b", v2Buffer("a/b")],
      ["a?b", v2Buffer("a?b")],
    ]);
    const summary = await collectLogExport([round("a/b", "a/b"), round("a?b", "a?b")], memoryLogs(map));
    expect(summary.exported).toBe(2);
    const files = readZip(buildLogExportZip(summary, new Date("2026-12-16T12:00:00.000Z")));
    expect([...files.keys()].filter((name) => name.endsWith(".aimlog")).sort())
      .toEqual(["a_b-2.aimlog", "a_b.aimlog"]);
  });
});
