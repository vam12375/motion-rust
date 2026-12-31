import { useEffect, useState, type ReactNode } from "react";
import {
  cachedAssetThumbnail,
  loadAssetThumbnail,
  rememberAssetThumbnail,
  type Asset,
} from "../bridge/assets";

type ThumbnailAsset = Pick<Asset, "id" | "name"> & Partial<Pick<Asset, "thumbnailDataUrl">>;

/** 立即加载缩略图（用于画布节点、生成历史等已挂载即需显示的场景）。 */
export function useAssetThumbnail(asset: ThumbnailAsset | null | undefined): string | null {
  const [url, setUrl] = useState<string | null>(() => {
    if (!asset) return null;
    if (asset.thumbnailDataUrl) return asset.thumbnailDataUrl;
    return cachedAssetThumbnail(asset.id) ?? null;
  });

  useEffect(() => {
    if (!asset) {
      setUrl(null);
      return;
    }
    if (asset.thumbnailDataUrl) {
      rememberAssetThumbnail(asset.id, asset.thumbnailDataUrl);
      setUrl(asset.thumbnailDataUrl);
      return;
    }
    const cached = cachedAssetThumbnail(asset.id);
    if (cached !== undefined) {
      setUrl(cached);
      return;
    }
    let cancelled = false;
    void loadAssetThumbnail(asset.id).then((value) => {
      if (!cancelled) setUrl(value);
    });
    return () => {
      cancelled = true;
    };
  }, [asset?.id, asset?.thumbnailDataUrl]);

  return url;
}

/** 进入视口（含 240px 预加载区域）后才请求缩略图，用于素材列表等长列表场景。 */
export function useLazyAssetThumbnail(asset: ThumbnailAsset) {
  const [element, setElement] = useState<Element | null>(null);
  const [shouldLoad, setShouldLoad] = useState(Boolean(asset.thumbnailDataUrl));

  useEffect(() => {
    if (asset.thumbnailDataUrl) setShouldLoad(true);
  }, [asset.thumbnailDataUrl]);

  useEffect(() => {
    if (shouldLoad || !element) return;
    if (typeof IntersectionObserver === "undefined") {
      setShouldLoad(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [shouldLoad, element]);

  const url = useAssetThumbnail(shouldLoad ? asset : null);
  return { ref: setElement, url };
}

export function AssetThumbnail({
  asset,
  className = "",
  fallback,
}: {
  asset: ThumbnailAsset;
  className?: string;
  fallback: ReactNode;
}) {
  const { ref, url } = useLazyAssetThumbnail(asset);
  return (
    <span
      ref={ref}
      className={`inline-flex items-center justify-center overflow-hidden ${className}`}
    >
      {url ? (
        <img src={url} alt={asset.name} className="h-full w-full object-cover" />
      ) : (
        fallback
      )}
    </span>
  );
}
