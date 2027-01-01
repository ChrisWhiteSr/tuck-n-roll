import { analyzeRecording, type EngineRecording } from './RealSampleEngine';

self.onmessage = ({ data }: MessageEvent<EngineRecording>) => {
  const slices = analyzeRecording(data);
  self.postMessage(slices, { transfer: slices.flatMap(s => [s.wave.buffer, s.detail.buffer]) });
};
