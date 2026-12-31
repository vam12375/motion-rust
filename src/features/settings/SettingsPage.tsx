import { useCallback, useEffect, useState } from "react";
import {
  defaultAspectRatio,
  themePreference,
  useAppStore,
  type ThemePreference,
} from "../../app/store";
import { DAY_END_HOUR, DAY_START_HOUR } from "../../app/theme";
import { api } from "../../shared/bridge/client";
import { ASPECT_RATIOS, aspectRatioValue, type AppDiagnostics } from "../../shared/bridge/types";
import { errorMessage } from "../../shared/format";
import { AspectRatioIcon } from "../../shared/ui/AspectRatioIcon";
import { Button } from "../../shared/ui/Button";
import { THEME_OPTIONS } from "../../shared/ui/ThemeSwitch";
import { CheckIcon, RefreshIcon } from "../../shared/ui/icons";
import { GatewaySettings } from "./GatewaySettings";

function ThemePreview({ theme }: { theme: ThemePreference }) {
  const dark = theme === "dark";
  return (
    <span
      aria-hidden="true"
      className={`relative flex h-13 w-full overflow-hidden rounded-md border border-[#8890a8]/25 ${
        dark ? "bg-[#111319] text-[#393e51]" : "bg-[#f4f5fb] text-[#dfe3ef]"
      }`}
    >
      <span className={`flex w-[28%] flex-col gap-1 p-1.5 ${dark ? "bg-[#20232d]" : "bg-white"}`}>
        <span className="mb-0.5 size-1.5 rounded-xs bg-[#6866e7]" />
        <span className="h-1 rounded bg-current" />
        <span className="h-1 rounded bg-current" />
        <span className="h-1 w-2/3 rounded bg-current" />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="h-1.5 w-1/2 rounded bg-current" />
        <span className="flex flex-1 gap-1">
          <span className="flex-1 rounded-sm bg-[#807eeb]" />
          <span className="flex-1 rounded-sm bg-current" />
        </span>
      </span>
      {theme === "auto" && (
        <span className="absolute inset-0 [clip-path:polygon(60%_0,100%_0,100%_100%,39%_100%)]">
          <ThemePreview theme="dark" />
        </span>
      )}
    </span>
  );
}

const choiceStyle =
  "flex min-w-0 cursor-pointer flex-col items-center justify-between rounded-lg border border-line bg-base/40 text-fg-muted transition-colors hover:border-accent/60 hover:text-fg aria-pressed:border-accent aria-pressed:bg-accent/[0.07] aria-pressed:text-accent";

function Defaults() {
  const settings = useAppStore((state) => state.settings);
  const setSetting = useAppStore((state) => state.setSetting);
  const current = defaultAspectRatio(settings);
  const preference = themePreference(settings);
  return (
    <section className="surface grid grid-cols-2 divide-x divide-line">
      <div className="px-5 py-4">
        <h2 className="text-[15px] font-semibold">外观</h2>
        <p className="mt-1 text-xs text-fg-subtle">
          自动模式在本地时间 {String(DAY_START_HOUR).padStart(2, "0")}:00–{DAY_END_HOUR}:00
          使用日间外观。
        </p>
        <div role="group" aria-label="外观" className="mt-4 grid grid-cols-3 gap-2">
          {THEME_OPTIONS.map(({ value, label, Icon }) => (
            <button
              type="button"
              key={value}
              aria-pressed={value === preference}
              className={`${choiceStyle} gap-2 p-1.5 pb-2`}
              onClick={() => void setSetting("theme", value)}
            >
              <ThemePreview theme={value} />
              <span className="flex items-center gap-1.5 text-xs font-medium">
                <Icon className="size-3.5" />
                {label}
              </span>
            </button>
          ))}
        </div>
      </div>
      <div className="flex flex-col px-5 py-4">
        <h2 className="text-[15px] font-semibold">默认画幅</h2>
        <p className="mt-1 text-xs text-fg-subtle">新项目使用此画幅，之后可在「编辑项目」中调整。</p>
        <div role="group" aria-label="默认画幅" className="mt-4 grid flex-1 grid-cols-5 gap-2">
          {ASPECT_RATIOS.map((ratio) => {
            const active = ratio === current;
            const value = aspectRatioValue(ratio);
            const height = Math.min(32, 38 / value);
            return (
              <button
                key={ratio}
                type="button"
                aria-pressed={active}
                aria-label={`默认画幅 ${ratio}`}
                onClick={() => void setSetting("defaultAspectRatio", ratio)}
                className={`${choiceStyle} relative pb-2`}
              >
                {active && <CheckIcon className="absolute top-1 right-1 size-3.5" />}
                <span className="grid flex-1 place-items-center">
                  <AspectRatioIcon
                    width={Math.round(value * height)}
                    height={Math.round(height)}
                    active={active}
                  />
                </span>
                <span className="font-mono text-xs">{ratio}</span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function Diagnostics() {
  const [diagnostics, setDiagnostics] = useState<AppDiagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    setDiagnostics(null);
    api.app
      .diagnostics()
      .then(setDiagnostics)
      .catch((err) => setError(errorMessage(err)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(reload, [reload]);

  return (
    <div className="min-w-0 px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold">运行环境诊断</h2>
        <Button variant="ghost" size="sm" className="-mr-2" onClick={reload} disabled={loading}>
          <RefreshIcon className={loading ? "size-3.5 animate-spin" : "size-3.5"} />
          重新检测
        </Button>
      </div>
      <dl aria-live="polite" className="mt-1 divide-y divide-line text-xs">
        {(
          [
            ["FFmpeg", diagnostics?.ffmpegAvailable],
            ["ffprobe", diagnostics?.ffprobeAvailable],
          ] as const
        ).map(([name, available]) => (
          <div key={name} className="flex items-center justify-between gap-3 py-2.5">
            <dt className="font-mono">{name}</dt>
            <dd
              className={
                available == null ? "text-fg-subtle" : available ? "text-success" : "text-danger"
              }
            >
              {available == null ? (
                loading ? (
                  "检测中…"
                ) : (
                  "—"
                )
              ) : (
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-1.5 rounded-full bg-current" />
                  {available ? "可用" : "未检测到"}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
      {diagnostics?.ffmpegVersion && (
        <p className="meta-text mt-1 break-all text-fg-subtle select-all">
          {diagnostics.ffmpegVersion}
        </p>
      )}
      {diagnostics && (!diagnostics.ffmpegAvailable || !diagnostics.ffprobeAvailable) && (
        <p className="mt-2 text-xs leading-5 text-danger">
          缩略图、媒体信息和导出需要 FFmpeg 与 ffprobe。请安装并将两者加入 PATH。
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs wrap-anywhere text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

function AppInfo() {
  const appInfo = useAppStore((s) => s.appInfo);
  return (
    <div className="min-w-0 px-5 py-4">
      <h2 className="text-[15px] leading-7.5 font-semibold">应用信息</h2>
      <dl className="mt-1 divide-y divide-line">
        {[
          ["版本", appInfo?.version],
          ["数据目录", appInfo?.dataDir],
          ["默认项目目录", appInfo?.projectsDir],
        ].map(([label, value]) => (
          <div key={label} className="flex items-baseline gap-3 py-2.5 text-xs">
            <dt className="w-20 shrink-0 text-fg-muted">{label}</dt>
            <dd className="font-mono break-all select-all">{value || "—"}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function SettingsPage() {
  return (
    <div className="mx-auto max-w-[1180px] space-y-5 px-5 py-6 xl:px-7">
      <Defaults />
      <GatewaySettings />
      <section className="surface grid grid-cols-2 divide-x divide-line">
        <AppInfo />
        <Diagnostics />
      </section>
    </div>
  );
}
