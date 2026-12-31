import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  defaultAspectRatio,
  themePreference,
  useAppStore,
  type ThemePreference,
} from "../../app/store";
import {
  DAY_END_HOUR,
  DAY_START_HOUR,
  useThemeSync,
} from "../../app/theme";
import { api } from "../../shared/bridge/client";
import { ASPECT_RATIOS, aspectRatioValue, type AppDiagnostics } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { useReveal } from "../../shared/motion";
import { AspectRatioIcon } from "../../shared/ui/AspectRatioIcon";
import { Button } from "../../shared/ui/Button";
import {
  AutoThemeIcon,
  InfoIcon,
  MoonIcon,
  RefreshIcon,
  SettingsIcon,
  SunIcon,
} from "../../shared/ui/icons";
import { GatewaySettings } from "./GatewaySettings";

const THEME_OPTIONS: {
  value: ThemePreference;
  label: string;
  hint: string;
  icon: ReactNode;
}[] = [
  {
    value: "auto",
    label: "自动",
    hint: "跟随系统时间",
    icon: <AutoThemeIcon className="h-4 w-4" />,
  },
  {
    value: "light",
    label: "日间",
    hint: "始终浅色",
    icon: <SunIcon className="h-4 w-4" />,
  },
  {
    value: "dark",
    label: "夜间",
    hint: "始终深色",
    icon: <MoonIcon className="h-4 w-4" />,
  },
];

function frameSize(ratio: string): { width: number; height: number } {
  const value = aspectRatioValue(ratio);
  const maxWidth = 20;
  const maxHeight = 14;
  if (value >= maxWidth / maxHeight) {
    return { width: maxWidth, height: Math.max(3, Math.round(maxWidth / value)) };
  }
  return { width: Math.max(3, Math.round(maxHeight * value)), height: maxHeight };
}

function Card({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section
      data-reveal
      className="rounded-2xl border border-line bg-panel p-6"
    >
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold tracking-tight text-fg">{title}</h3>
          <p className="mt-1 text-xs text-fg-muted">{description}</p>
        </div>
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line bg-raised text-accent">
          {icon}
        </div>
      </div>
      <div className="mt-5">{children}</div>
    </section>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 px-4 py-3 sm:flex-row sm:items-baseline sm:gap-6">
      <dt className="field-label w-24 shrink-0">{label}</dt>
      <dd className="break-all font-mono text-xs leading-relaxed text-fg-muted select-all">
        {value}
      </dd>
    </div>
  );
}

function DiagnosticsCard() {
  const [diagnostics, setDiagnostics] = useState<AppDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    api.app
      .diagnostics()
      .then((value) => setDiagnostics(value))
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const badge = (available: boolean) => (
    <span
      className={`chip ${
        available
          ? "border-success/40 bg-success/10 text-success"
          : "border-danger/40 bg-danger/10 text-danger"
      }`}
    >
      {available ? "可用" : "未检测到"}
    </span>
  );

  return (
    <Card
      icon={<InfoIcon className="h-4 w-4" />}
      title="运行环境诊断"
      description="缩略图、示例片段与时间线导出依赖本机 FFmpeg / ffprobe。"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-base/50 px-4 py-3 text-xs">
            <span className="text-fg-muted">FFmpeg</span>
            {diagnostics ? (
              badge(diagnostics.ffmpegAvailable)
            ) : (
              <span className="meta-text text-fg-subtle">
                {loading ? "检测中…" : "—"}
              </span>
            )}
          </div>
          {diagnostics?.ffmpegVersion ? (
            <p className="meta-text break-all px-1 text-fg-subtle">
              {diagnostics.ffmpegVersion}
            </p>
          ) : null}
          <div className="flex items-center justify-between gap-3 rounded-xl border border-line bg-base/50 px-4 py-3 text-xs">
            <span className="text-fg-muted">ffprobe</span>
            {diagnostics ? (
              badge(diagnostics.ffprobeAvailable)
            ) : (
              <span className="meta-text text-fg-subtle">
                {loading ? "检测中…" : "—"}
              </span>
            )}
          </div>
          {diagnostics && !diagnostics.ffmpegAvailable ? (
            <p className="px-1 text-[11px] leading-relaxed text-danger">
              未检测到 FFmpeg：请安装 FFmpeg 并确保 ffmpeg / ffprobe 在 PATH 中（macOS 可执行 brew install ffmpeg）。
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="px-1 text-[11px] text-danger">
              {error}
            </p>
          ) : null}
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={reload}
          disabled={loading}
          className="shrink-0"
        >
          <RefreshIcon className="h-3.5 w-3.5" />
          重新检测
        </Button>
      </div>
    </Card>
  );
}

export function SettingsPage() {
  const appInfo = useAppStore((state) => state.appInfo);
  const settings = useAppStore((state) => state.settings);
  const setSetting = useAppStore((state) => state.setSetting);
  const current = defaultAspectRatio(settings);
  const preference = themePreference(settings);
  const resolved = useThemeSync();
  const rootRef = useReveal<HTMLDivElement>();

  return (
    <div ref={rootRef} className="mx-auto max-w-3xl px-10 py-10">
      <div className="border-b border-line pb-6">
        <div data-reveal className="eyebrow">
          Preferences
        </div>
        <h2
          data-reveal
          className="mt-3 font-display text-5xl italic leading-none tracking-tight text-fg"
        >
          Settings
        </h2>
        <p data-reveal className="mt-3 text-sm text-fg-muted">
          调整外观与创作默认值，查看本地数据位置与模型连接状态。
        </p>
      </div>

      <div className="mt-8 space-y-5">
        <Card
          icon={
            resolved === "light" ? (
              <SunIcon className="h-4 w-4" />
            ) : (
              <MoonIcon className="h-4 w-4" />
            )
          }
          title="外观"
          description={`当前为${resolved === "light" ? "日间模式" : "夜间模式"}。默认按系统时间自动切换。`}
        >
          <div className="grid grid-cols-3 gap-2">
            {THEME_OPTIONS.map((option) => {
              const active = option.value === preference;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void setSetting("theme", option.value)}
                  className={`flex cursor-pointer flex-col items-start gap-1.5 rounded-xl border px-3.5 py-3 text-left transition-colors ${
                    active
                      ? "border-accent/70 bg-accent/10 text-accent"
                      : "border-line bg-base/60 text-fg-muted hover:border-line-strong hover:text-fg"
                  }`}
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {option.icon}
                    {option.label}
                  </span>
                  <span
                    className={`text-[11px] leading-relaxed ${active ? "text-accent/80" : "text-fg-subtle"}`}
                  >
                    {option.hint}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-3 text-xs leading-relaxed text-fg-subtle">
            自动模式在 {String(DAY_START_HOUR).padStart(2, "0")}:00–
            {String(DAY_END_HOUR).padStart(2, "0")}:00 使用日间模式，其余时间使用夜间模式。
          </p>
        </Card>

        <Card
          icon={<SettingsIcon className="h-4 w-4" />}
          title="创作默认值"
          description="新建项目时预选的画幅，可随时修改。"
        >
          <div className="flex flex-wrap gap-2">
            {ASPECT_RATIOS.map((ratio) => {
              const active = ratio === current;
              const size = frameSize(ratio);
              return (
                <button
                  key={ratio}
                  type="button"
                  aria-pressed={active}
                  aria-label={`默认画幅 ${ratio}`}
                  onClick={() => void setSetting("defaultAspectRatio", ratio)}
                  className={`flex cursor-pointer items-center gap-2.5 rounded-xl border px-3 py-2 transition-colors ${
                    active
                      ? "border-accent/70 bg-accent/10 text-accent"
                      : "border-line bg-raised text-fg-muted hover:border-line-strong hover:text-fg"
                  }`}
                >
                  <AspectRatioIcon
                    width={size.width}
                    height={size.height}
                    active={active}
                  />
                  <span className="font-mono text-[11px]">{ratio}</span>
                </button>
              );
            })}
          </div>
        </Card>

        <Card
          icon={<InfoIcon className="h-4 w-4" />}
          title="应用信息"
          description="所有项目数据默认保存在本机，不会上传到云端。"
        >
          <dl className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-base/50">
            <InfoRow label="版本" value={appInfo?.version ?? "—"} />
            <InfoRow label="数据目录" value={appInfo?.dataDir ?? "—"} />
            <InfoRow label="项目目录" value={appInfo?.projectsDir ?? "—"} />
          </dl>
        </Card>

        <DiagnosticsCard />

        <GatewaySettings />
      </div>
    </div>
  );
}
