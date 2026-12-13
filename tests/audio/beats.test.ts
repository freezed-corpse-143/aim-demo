import { expect, it } from "vitest";
import { ANALYZER_VERSION, analyzeMusic, BeatAnalyzer, beatsOf } from "../../src/audio/beats";

const rate = 48000;

/** 合成底鼓：60–90 Hz 衰减正弦加一点高频，模拟真实打击的宽带起音。 */
function drums(bpm: number, seconds: number, phaseMs = 0) {
  const samples = new Float32Array(Math.round(seconds * rate));
  const period = 60 / bpm;
  for (let t = phaseMs / 1000; t < seconds - 0.05; t += period) {
    const start = Math.round(t * rate);
    for (let i = 0; i < Math.round(0.05 * rate) && start + i < samples.length; i++) {
      const time = i / rate;
      samples[start + i] += Math.sin(2 * Math.PI * 70 * time) * Math.exp(-time * 45)
        + Math.sin(2 * Math.PI * 900 * time) * Math.exp(-time * 120) * 0.4;
    }
  }
  return samples;
}

it("从合成鼓点估出速度、相位与拍序", () => {
  const samples = drums(120, 8, 250);
  const result = analyzeMusic(samples, rate);
  expect(result.bpm).toBeGreaterThan(116);
  expect(result.bpm).toBeLessThan(124);
  expect(result.segments.length).toBeGreaterThan(0);
  const beats = beatsOf(result);
  expect(beats.length).toBeGreaterThan(12);
  for (const ms of beats) {
    const offset = ((ms - 250) % 500 + 500) % 500;
    expect(Math.min(offset, 500 - offset)).toBeLessThan(35);
  }
  const segment = result.segments[0];
  expect(segment.anchorIndex).toBe(segment.beats[0].index);
  expect(beats).toEqual([...beats].sort((a, b) => a - b));
});

it("分块送入与整段一致，且不依赖分块边界", () => {
  const samples = drums(145, 6, 90);
  const whole = analyzeMusic(samples, rate);
  const analyzer = new BeatAnalyzer(rate);
  for (let at = 0; at < samples.length; at += 25000) analyzer.push(samples.subarray(at, at + 25000));
  expect(analyzer.finish(samples.length)).toEqual(whole);
});

it("长曲不因周期量化漂移而丢掉半数拍", () => {
  // 60 s 在 47 帧周期的旧实现上累计漂移已超过 3 拍，半数槽落在搜索窗外。
  const result = analyzeMusic(drums(120, 60, 0), rate);
  expect(Math.abs(result.bpm - 120)).toBeLessThan(1);
  const beats = beatsOf(result);
  expect(beats.length).toBeGreaterThan(112);
  // 曲尾边缘可能多检一拍，只核对中段是否仍咬在 500 ms 网格上。
  const middle = beats.filter((ms) => ms > 5000 && ms < 55000);
  expect(middle.length).toBeGreaterThan(90);
  for (const ms of middle) {
    const offset = ((ms % 500) + 500) % 500;
    expect(Math.min(offset, 500 - offset)).toBeLessThan(35);
  }
});

it("静音或纯噪声不虚构拍点", () => {
  expect(analyzeMusic(new Float32Array(rate * 4), rate)).toEqual({ bpm: 0, segments: [] });
  const noise = new Float32Array(rate * 4);
  let seed = 7;
  for (let i = 0; i < noise.length; i++) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    noise[i] = (seed / 2147483648 - 0.5) * 0.02;
  }
  expect(analyzeMusic(noise, rate).segments).toEqual([]);
});

it("慢速曲目不会被误判成倍速", () => {
  const result = analyzeMusic(drums(84, 9, 0), rate);
  expect(beatsOf(result).length).toBeGreaterThan(8);
  expect(Math.abs(result.bpm - 84)).toBeLessThan(6);
});

it("版本号随算法变化，供缓存失效", () => {
  expect(ANALYZER_VERSION).toMatch(/^stft-\d+$/);
});
