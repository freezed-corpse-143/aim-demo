import { expect, it } from "vitest";
import { analyzeMusic } from "../../src/audio/beats";
import { computeStats, summarize } from "../../src/model/metrics";
import { migrateRound } from "../../src/store/migrations";
import { spawnerFromParams } from "../../src/app/round";
import type { Round } from "../../src/model/types";

/**
 * 阈值按本机实测留 8–10 倍余量，只为拦住数量级退化（O(n²)、整曲复制、
 * 每帧重算），不追求机器间可比。实测值打印在 CI 日志里当基线。
 */

const rate = 48000;

function drums(bpm: number, seconds: number) {
  const samples = new Float32Array(Math.round(seconds * rate));
  for (let t = 0; t < seconds - 0.05; t += 60 / bpm) {
    const start = Math.round(t * rate);
    for (let i = 0; i < Math.round(0.05 * rate) && start + i < samples.length; i++) {
      const time = i / rate;
      samples[start + i] += Math.sin(2 * Math.PI * 70 * time) * Math.exp(-time * 45);
    }
  }
  return samples;
}

function round(index: number): Round {
  const startedAt = new Date(1_700_000_000_000 + index * 1000).toISOString();
  const params = { durationSec: 60, radiusPx: 16, areaW: 0.6, areaH: 0.6, refreshDelayMs: 0, preset: "standard" as const };
  return migrateRound({
    id: `${Date.parse(startedAt)}-${index.toString(36)}`, startedAt, durationMs: 60_000,
    params, canvas: { w: 1440, h: 900, dpr: 2 }, input: { sensitivity: 1, dpi: 800, yawPerCountDeg: 0.07 },
    seed: index, spawner: spawnerFromParams(params, index), clicks: 400, misses: 40,
    hits: Array.from({ length: 360 }, (_, i) => ({ x: (i % 24) / 24, y: Math.floor(i / 24) / 15, rt: 200 + (i % 120), tMs: i * 150 })),
  });
}

it("60 秒音乐分析在 4 秒内完成", () => {
  const samples = drums(120, 60);
  const started = performance.now();
  const result = analyzeMusic(samples, rate);
  const elapsed = performance.now() - started;
  console.log(`[perf] analyze 60 s: ${elapsed.toFixed(0)} ms, bpm=${result.bpm}, beats=${result.segments[0]?.beats.length ?? 0}`);
  expect(result.bpm).toBeGreaterThan(118);
  expect(result.bpm).toBeLessThan(122);
  expect(elapsed).toBeLessThan(4000);
});

it("200 局历史求和在 50 ms 内完成", () => {
  const rounds = Array.from({ length: 200 }, (_, i) => round(i));
  const started = performance.now();
  const summary = summarize(rounds);
  const stats = rounds.map(computeStats);
  const elapsed = performance.now() - started;
  console.log(`[perf] 200 rounds summarize: ${elapsed.toFixed(0)} ms`);
  expect(summary.count).toBe(200);
  expect(stats.length).toBe(200);
  expect(elapsed).toBeLessThan(50);
});

it("带 360 命中的单局迁移在 20 ms 内完成", () => {
  const raw = round(1);
  const started = performance.now();
  for (let i = 0; i < 20; i++) migrateRound(raw);
  const elapsed = performance.now() - started;
  console.log(`[perf] migrate 20 x 360-hit round: ${elapsed.toFixed(0)} ms`);
  expect(elapsed).toBeLessThan(20);
});
