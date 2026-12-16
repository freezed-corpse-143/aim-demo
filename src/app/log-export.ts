import type { LogStore, Round } from "../model/types";
import { decodeRoundLog, LOG_RETENTION } from "./log";

export type LogExportState = "exported" | "missing" | "corrupt";

export interface LogExportEntry {
  roundId: string;
  startedAt: string;
  status: LogExportState;
  formatVersion?: 1 | 2;
  runId?: string;
  bytes?: Uint8Array;
  reason?: string;
}

export interface LogExportSummary {
  totalRounds: number;
  exported: number;
  missing: number;
  corrupt: number;
  legacyV1: number;
  currentV2: number;
  entries: LogExportEntry[];
}

/** 按当前历史枚举日志：缺失（未记录/超留存/不可读）与损坏分别计数，只保留校验通过的有效文件。 */
export async function collectLogExport(
  rounds: Round[],
  logs: LogStore | null,
): Promise<LogExportSummary> {
  const entries: LogExportEntry[] = [];
  let exported = 0;
  let missing = 0;
  let corrupt = 0;
  let legacyV1 = 0;
  let currentV2 = 0;

  for (const round of rounds) {
    if (!round.logId) {
      missing++;
      entries.push({
        roundId: round.id, startedAt: round.startedAt, status: "missing",
        reason: "未记录或日志未保存",
      });
      continue;
    }
    if (!logs) {
      missing++;
      entries.push({
        roundId: round.id, startedAt: round.startedAt, status: "missing",
        reason: "行为日志存储不可用",
      });
      continue;
    }
    let buf: ArrayBuffer | null;
    try {
      buf = await logs.get(round.logId);
    } catch {
      missing++;
      entries.push({
        roundId: round.id, startedAt: round.startedAt, status: "missing",
        reason: "读取行为日志失败",
      });
      continue;
    }
    if (!buf) {
      missing++;
      entries.push({
        roundId: round.id, startedAt: round.startedAt, status: "missing",
        reason: `日志缺失（可能超过 ${LOG_RETENTION} 局留存上限或写入失败）`,
      });
      continue;
    }
    try {
      const decoded = decodeRoundLog(buf);
      if (decoded.roundId !== round.id) {
        corrupt++;
        entries.push({
          roundId: round.id, startedAt: round.startedAt, status: "corrupt",
          reason: "日志 roundId 与成绩不一致",
        });
        continue;
      }
      const version = decoded.schemaVersion;
      const bytes = new Uint8Array(buf);
      exported++;
      if (version === 1) legacyV1++;
      else currentV2++;
      entries.push({
        roundId: round.id,
        startedAt: round.startedAt,
        status: "exported",
        formatVersion: version,
        ...(version === 2 ? { runId: decoded.runId } : {}),
        bytes,
      });
    } catch {
      corrupt++;
      entries.push({
        roundId: round.id, startedAt: round.startedAt, status: "corrupt",
        reason: "文件校验失败",
      });
    }
  }

  return {
    totalRounds: rounds.length,
    exported,
    missing,
    corrupt,
    legacyV1,
    currentV2,
    entries,
  };
}

export function exportStatusLabel(summary: LogExportSummary): string {
  return `已导出 ${summary.exported} 个有效日志（V1 ${summary.legacyV1} / V2 ${summary.currentV2}）；`
    + `缺失 ${summary.missing} 局（未记录、超过 ${LOG_RETENTION} 局留存上限或写入失败）；`
    + `损坏 ${summary.corrupt} 局已跳过；导出范围：全部历史 ${summary.totalRounds} 局。`;
}

/* ------------------------------------------------------------------ ZIP（store，无压缩） */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function safeName(roundId: string): string {
  const cleaned = roundId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_");
  return cleaned || "round";
}

function zipEntries(
  entries: Array<{ name: string; data: Uint8Array }>,
  now: Date,
): Uint8Array {
  const encoder = new TextEncoder();
  const names = entries.map((entry) => encoder.encode(entry.name));
  const time = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const date = (((Math.max(1980, now.getFullYear()) - 1980) << 9)
    | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  const localSize = entries.reduce((sum, entry, i) =>
    sum + 30 + names[i]!.byteLength + entry.data.byteLength, 0);
  const centralSize = entries.reduce((sum, _entry, i) =>
    sum + 46 + names[i]!.byteLength, 0);
  const out = new Uint8Array(localSize + centralSize + 22);
  const view = new DataView(out.buffer);
  const offsets: number[] = [];
  let offset = 0;
  const writeU16 = (value: number): void => { view.setUint16(offset, value, true); offset += 2; };
  const writeU32 = (value: number): void => { view.setUint32(offset, value, true); offset += 4; };

  const crcs = entries.map((entry) => crc32(entry.data));
  entries.forEach((entry, i) => {
    offsets.push(offset);
    const name = names[i]!;
    const crc = crcs[i]!;
    writeU32(0x04034b50);
    writeU16(20);
    writeU16(0x0800);
    writeU16(0);
    writeU16(time);
    writeU16(date);
    writeU32(crc);
    writeU32(entry.data.byteLength);
    writeU32(entry.data.byteLength);
    writeU16(name.byteLength);
    writeU16(0);
    out.set(name, offset);
    offset += name.byteLength;
    out.set(entry.data, offset);
    offset += entry.data.byteLength;
  });

  const centralStart = offset;
  entries.forEach((entry, i) => {
    const name = names[i]!;
    const crc = crcs[i]!;
    writeU32(0x02014b50);
    writeU16(20);
    writeU16(20);
    writeU16(0x0800);
    writeU16(0);
    writeU16(time);
    writeU16(date);
    writeU32(crc);
    writeU32(entry.data.byteLength);
    writeU32(entry.data.byteLength);
    writeU16(name.byteLength);
    writeU16(0);
    writeU16(0);
    writeU16(0);
    writeU16(0);
    writeU32(0);
    writeU32(offsets[i]!);
    out.set(name, offset);
    offset += name.byteLength;
  });

  const centralDirectorySize = offset - centralStart;
  writeU32(0x06054b50);
  writeU16(0);
  writeU16(0);
  writeU16(entries.length);
  writeU16(entries.length);
  writeU32(centralDirectorySize);
  writeU32(centralStart);
  writeU16(0);
  return out;
}

/** 生成批量导出 ZIP：manifest.json + 每局一个有效 .aimlog（旧 V1 保持原格式）。 */
export function buildLogExportZip(summary: LogExportSummary, now = new Date()): Uint8Array {
  const encoder = new TextEncoder();
  const files: Array<{ name: string; data: Uint8Array }> = [];
  const used = new Set<string>();
  for (const entry of summary.entries) {
    if (entry.status !== "exported" || !entry.bytes) continue;
    const base = safeName(entry.roundId);
    let name = `${base}.aimlog`;
    let seq = 2;
    while (used.has(name)) name = `${base}-${seq++}.aimlog`;
    used.add(name);
    files.push({ name, data: entry.bytes });
  }
  const manifest = {
    schemaVersion: 1,
    exportedAt: now.toISOString(),
    scope: "all-history-rounds",
    retention: { logLimit: LOG_RETENTION },
    totals: {
      rounds: summary.totalRounds,
      exported: summary.exported,
      missing: summary.missing,
      corrupt: summary.corrupt,
      legacyV1: summary.legacyV1,
      currentV2: summary.currentV2,
    },
    rounds: summary.entries.map((entry) => ({
      roundId: entry.roundId,
      startedAt: entry.startedAt,
      status: entry.status,
      formatVersion: entry.formatVersion ?? null,
      runId: entry.runId ?? null,
      reason: entry.reason ?? null,
    })),
  };
  const manifestBytes = encoder.encode(JSON.stringify(manifest, null, 2));
  files.unshift({ name: "manifest.json", data: manifestBytes });
  return zipEntries(files, now);
}
