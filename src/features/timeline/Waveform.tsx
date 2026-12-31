import { memo, useEffect, useRef, useState } from "react";
import { assetsApi } from "../../shared/bridge/assets";
import { convertFileSrc, isTauriRuntime } from "../../shared/bridge/runtime";

const PEAKS_PER_SECOND = 100;
const cache = new Map<string, Promise<Float32Array | null>>();
let queue = Promise.resolve();

// 解码只为生成峰值图，不占用播放用的 AudioContext。串行处理并仅缓存降采样后的包络。
async function decodePeaks(path: string): Promise<Float32Array> {
  const response = await fetch(convertFileSrc(path));
  if (!response.ok || Number(response.headers.get("content-length")) > 96 * 1024 * 1024) {
    throw new Error("无法读取音频波形");
  }
  const context = new OfflineAudioContext(1, 1, 8000);
  const audio = await context.decodeAudioData(await response.arrayBuffer());
  const peaks = new Float32Array(Math.ceil(audio.duration * PEAKS_PER_SECOND));
  const group = audio.sampleRate / PEAKS_PER_SECOND;
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const samples = audio.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      const index = Math.floor(i / group);
      peaks[index] = Math.max(peaks[index], Math.abs(samples[i]));
    }
  }
  return peaks;
}

function loadPeaks(path: string, assetId: string) {
  const cached = cache.get(path);
  if (cached) return cached;
  const request = queue.then(async () => {
    // 桌面优先使用 FFmpeg，覆盖 WebView 可能无法解码的格式。
    if (isTauriRuntime) {
      try {
        const peaks = await assetsApi.waveform(assetId);
        if (peaks.length) return Float32Array.from(peaks);
      } catch { /* 本机 FFmpeg 不可用时尝试内置解码器。 */ }
    }
    return decodePeaks(path);
  }).catch(() => null);
  queue = request.then(() => {});
  cache.set(path, request);
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  return request;
}

/** 长片段只绘制滚动区域内的像素，缩放、裁切时重用原始素材的峰值。 */
export const Waveform = memo(function Waveform({ path, assetId, trimStart, pps, offset, width }: {
  path: string;
  assetId: string;
  trimStart: number;
  pps: number;
  offset: number;
  width: number;
}) {
  const [peaks, setPeaks] = useState<Float32Array | null>();
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    void loadPeaks(path, assetId).then((data) => { if (!cancelled) setPeaks(data); });
    return () => { cancelled = true; };
  }, [path, assetId]);
  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!peaks || !node || !ctx) return;
    const draw = () => {
      node.width = Math.ceil(width * devicePixelRatio);
      node.height = Math.ceil(18 * devicePixelRatio);
      ctx.scale(devicePixelRatio, devicePixelRatio);
      ctx.fillStyle = getComputedStyle(node).color;
      for (let x = 0; x < width; x += 2) {
        const from = (trimStart + (offset + x) / pps) * PEAKS_PER_SECOND;
        const to = Math.min(peaks.length, from + 2 * PEAKS_PER_SECOND / pps);
        let peak = 0;
        for (let i = Math.floor(from); i < to; i++) peak = Math.max(peak, peaks[i]);
        const height = Math.max(1, Math.min(18, peak * 18));
        ctx.fillRect(x, 9 - height / 2, 1.4, height);
      }
    };
    draw();
    const theme = new MutationObserver(draw);
    theme.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => theme.disconnect();
  }, [peaks, trimStart, width, offset, pps]);
  if (!peaks) return (
    <span className="pointer-events-none absolute bottom-1 truncate px-2 text-[10px] text-fg-subtle"
      style={{ left: offset, width }}>
      {peaks === null ? "波形暂不可用" : "正在分析音频…"}
    </span>
  );
  return (
    <canvas ref={canvas} role="img" aria-label="音频波形"
      className="pointer-events-none absolute bottom-0.5 h-[18px] text-success opacity-80"
      style={{ left: offset, width }} />
  );
});
