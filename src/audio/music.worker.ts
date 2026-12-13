import { BeatAnalyzer } from './beats';

type Input =
  | { type: 'start'; rate: number }
  | { type: 'chunk'; samples: Float32Array }
  | { type: 'finish'; frames: number };

let analyzer: BeatAnalyzer | null = null;

self.onmessage = ({ data }: MessageEvent<Input>) => {
  if (data.type === 'start') {
    analyzer = new BeatAnalyzer(data.rate);
    return;
  }
  if (data.type === 'chunk') {
    analyzer?.push(data.samples);
    return;
  }
  const result = analyzer?.finish(data.frames) ?? { bpm: 0, segments: [] };
  analyzer = null;
  self.postMessage(result);
};
