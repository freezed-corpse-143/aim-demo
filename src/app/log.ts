import type { LogEvent, RoundLog } from "../model/types";

/** 位置量化单位：1/8 CSS px，Int16 可覆盖 ±4096 px。 */
const QUANT = 8;

const clampInt16 = (value: number): number =>
  Math.max(-32768, Math.min(32767, Math.round(value * QUANT)));

export interface LogRecorder {
  /** 记一个等间隔采样；tMs 为局内时间。 */
  sample(
    tMs: number,
    px: number,
    py: number,
    target: { id: number; x: number; y: number } | null,
    flags?: number,
  ): void;
  /** 记一个离散事件。 */
  event(event: LogEvent): void;
  finish(meta: { durationMs: number; inputHz: number }): RoundLog;
}

/**
 * 采样缓冲：先写普通数组，结束时一次性转成 SoA TypedArray。
 * 60 s @120 Hz 只有 7200 个样本，转换成本可忽略，避免预分配容量猜错。
 */
export function createLogRecorder(sampleHz: 0 | 60 | 120): LogRecorder {
  const t: number[] = [];
  const px: number[] = [];
  const py: number[] = [];
  const tx: number[] = [];
  const ty: number[] = [];
  const targetId: number[] = [];
  const flags: number[] = [];
  const events: LogEvent[] = [];

  return {
    sample(tMs, x, y, target, flag = 0) {
      if (sampleHz === 0) return;
      t.push(Math.max(0, Math.round(tMs)));
      px.push(clampInt16(x));
      py.push(clampInt16(y));
      tx.push(target ? clampInt16(target.x) : -1);
      ty.push(target ? clampInt16(target.y) : -1);
      targetId.push(target ? target.id & 0xff : 0);
      flags.push(flag & 0xff);
    },

    event(event) {
      events.push(event);
    },

    finish(meta) {
      return {
        schemaVersion: 1,
        roundId: "",
        sampleHz,
        inputHz: meta.inputHz,
        durationMs: meta.durationMs,
        columns: {
          t: Int32Array.from(t),
          px: Int16Array.from(px),
          py: Int16Array.from(py),
          tx: Int16Array.from(tx),
          ty: Int16Array.from(ty),
          targetId: Uint8Array.from(targetId),
          flags: Uint8Array.from(flags),
        },
        events,
        dropped: 0,
      };
    },
  };
}

interface LogHeader {
  schemaVersion: 1;
  roundId: string;
  sampleHz: 0 | 60 | 120;
  inputHz: number;
  durationMs: number;
  dropped: number;
  n: number;
  events: LogEvent[];
}

const COLUMNS = ["t", "px", "py", "tx", "ty", "targetId", "flags"] as const;

/** 编码：4 字节头长 + UTF-8 JSON 头 + 7 列连续 TypedArray。 */
export function encodeRoundLog(log: RoundLog): ArrayBuffer {
  const header: LogHeader = {
    schemaVersion: 1,
    roundId: log.roundId,
    sampleHz: log.sampleHz,
    inputHz: log.inputHz,
    durationMs: log.durationMs,
    dropped: log.dropped,
    n: log.columns.t.length,
    events: log.events,
  };
  const headerBytes = new TextEncoder().encode(JSON.stringify(header));
  const n = header.n;
  const dataBytes = n * (4 + 2 * 4 + 1 + 1);
  const buf = new ArrayBuffer(4 + headerBytes.byteLength + dataBytes);
  const view = new DataView(buf);
  view.setUint32(0, headerBytes.byteLength, true);
  new Uint8Array(buf, 4, headerBytes.byteLength).set(headerBytes);

  let offset = 4 + headerBytes.byteLength;
  for (const key of COLUMNS) {
    const column = log.columns[key];
    const bytes = new Uint8Array(column.buffer, column.byteOffset, column.byteLength);
    new Uint8Array(buf, offset, bytes.byteLength).set(bytes);
    offset += bytes.byteLength;
  }
  return buf;
}

/** 解码：复制到对齐的新缓冲区，避免 Int32Array 在任意字节偏移上抛错。 */
export function decodeRoundLog(buf: ArrayBuffer): RoundLog {
  const headerLen = new DataView(buf).getUint32(0, true);
  const header = JSON.parse(
    new TextDecoder().decode(new Uint8Array(buf, 4, headerLen)),
  ) as LogHeader;
  let offset = 4 + headerLen;
  const take = (bytes: number): Uint8Array => {
    const slice = buf.slice(offset, offset + bytes);
    offset += bytes;
    return new Uint8Array(slice);
  };
  const n = header.n;
  const asI32 = (bytes: Uint8Array): Int32Array => {
    const view = new DataView(bytes.buffer);
    const out = new Int32Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getInt32(i * 4, true);
    return out;
  };
  const asI16 = (bytes: Uint8Array): Int16Array => {
    const view = new DataView(bytes.buffer);
    const out = new Int16Array(n);
    for (let i = 0; i < n; i++) out[i] = view.getInt16(i * 2, true);
    return out;
  };

  return {
    schemaVersion: 1,
    roundId: header.roundId,
    sampleHz: header.sampleHz,
    inputHz: header.inputHz,
    durationMs: header.durationMs,
    dropped: header.dropped,
    columns: {
      t: asI32(take(n * 4)),
      px: asI16(take(n * 2)),
      py: asI16(take(n * 2)),
      tx: asI16(take(n * 2)),
      ty: asI16(take(n * 2)),
      targetId: take(n * 1),
      flags: take(n * 1),
    },
    events: header.events,
  };
}
