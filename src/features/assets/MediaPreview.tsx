import { useState, type Ref } from "react";
import type { Asset } from "../../shared/bridge/assets";
import { convertFileSrc } from "../../shared/bridge/runtime";
import { useAssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { MusicIcon, VideoIcon } from "../../shared/ui/icons";

/** WebView 不支持当前编码时仍显示封面。浏览器预览模式只有缩略图。 */
export function MediaPreview({
  asset,
  videoRef,
}: {
  asset: Asset;
  videoRef?: Ref<HTMLVideoElement>;
}) {
  const [failedPath, setFailedPath] = useState<string | null>(null);
  const source = asset.absolutePath;
  const unavailable = !source || failedPath === source || source.startsWith("mock://");
  const poster = useAssetThumbnail(asset);
  const onError = () => setFailedPath(source);
  if (unavailable || !["audio", "video", "image"].includes(asset.kind)) {
    const Icon = asset.kind === "audio" ? MusicIcon : VideoIcon;
    return (
      <div className="relative flex h-full min-h-32 w-full items-center justify-center">
        {poster ? (
          <img src={poster} alt={asset.name} className="absolute inset-0 h-full w-full object-contain" />
        ) : (
          <Icon className="mb-5 h-7 w-7 text-white/70" />
        )}
        <span className="absolute bottom-3 rounded-md bg-black/65 px-2.5 py-1 text-xs text-white">
          {poster ? "仅显示缩略图" : "当前素材无法预览"}
        </span>
      </div>
    );
  }
  const src = convertFileSrc(source);
  if (asset.kind === "audio") {
    return (
      <div className="flex w-full max-w-lg flex-col items-center gap-6 px-6">
        <MusicIcon className="h-9 w-9 text-white/80" />
        <audio src={src} onError={onError} controls className="w-full" />
      </div>
    );
  }
  if (asset.kind === "image") {
    return <img src={src} onError={onError} alt={asset.name} className="h-full w-full object-contain" />;
  }
  return (
    <video
      ref={videoRef}
      aria-label={asset.name}
      src={src}
      onError={onError}
      poster={poster ?? undefined}
      controls
      className="h-full w-full object-contain"
    />
  );
}
