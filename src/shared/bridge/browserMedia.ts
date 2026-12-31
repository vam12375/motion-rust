import type { Asset } from "./assets";

// 浏览器的对象 URL 只对本次页面会话有效，不能把它作为素材路径写入项目数据。
const sources = new Map<string, string>();

export function previewPath(asset: Asset): string {
  return sources.get(asset.id) ?? asset.absolutePath;
}

export function releasePreview(asset: Asset) {
  const url = sources.get(asset.id);
  if (url) URL.revokeObjectURL(url);
  sources.delete(asset.id);
}

export async function readBrowserMedia(asset: Asset, file: File) {
  if (!file.size || !["video", "audio", "image"].includes(asset.kind)) return;
  const url = URL.createObjectURL(file);
  sources.set(asset.id, url);
  if (asset.kind === "image") return;

  const media = document.createElement(asset.kind === "audio" ? "audio" : "video");
  media.preload = "metadata";
  try {
    await new Promise<void>((resolve) => {
      const timeout = window.setTimeout(resolve, 3000);
      media.onloadedmetadata = media.onerror = () => {
        clearTimeout(timeout);
        resolve();
      };
      media.src = url;
    });
    if (Number.isFinite(media.duration) && media.duration > 0) asset.mediaInfo.duration = media.duration;
    if (media instanceof HTMLVideoElement && media.videoWidth) {
      asset.mediaInfo.width = media.videoWidth;
      asset.mediaInfo.height = media.videoHeight;
    }
    // HTMLMediaElement 不提供可靠的编码和帧率信息。
    asset.mediaInfo.fps = 0;
    asset.mediaInfo.codec = "";
  } finally {
    media.onloadedmetadata = media.onerror = null;
    media.removeAttribute("src");
    media.load();
  }
}
