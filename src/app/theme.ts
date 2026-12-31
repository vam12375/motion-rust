import { useEffect, useState } from "react";
import { isTauriRuntime } from "../shared/bridge/runtime";
import { themePreference, useAppStore, type ThemePreference } from "./store";

export type ResolvedTheme = "light" | "dark";

/** 与 --color-base（globals.css）及 index.html 首帧背景保持一致。 */
export const THEME_WINDOW_BACKGROUND: Record<ResolvedTheme, string> = {
  light: "#f6f7fa",
  dark: "#111319",
};

/** 日间模式时间窗口：06:00（含）至 18:00（不含）。 */
export const DAY_START_HOUR = 6;
export const DAY_END_HOUR = 18;

export function isDaytime(now: Date = new Date()): boolean {
  const hour = now.getHours();
  return hour >= DAY_START_HOUR && hour < DAY_END_HOUR;
}

export function resolveTheme(
  preference: ThemePreference,
  now: Date = new Date(),
): ResolvedTheme {
  if (preference === "light" || preference === "dark") return preference;
  return isDaytime(now) ? "light" : "dark";
}

let syncedWindowTheme: ResolvedTheme | null = null;
let pendingWindowSync: Promise<void> = Promise.resolve();

/**
 * 同步原生窗口外观：系统标题栏 / 窗口底色 / 圆角外缘都跟随应用主题，
 * 避免 macOS 系统为深色而应用是日间模式时，顶部出现一条黑色标题栏。
 */
function syncWindowChrome(theme: ResolvedTheme): void {
  if (!isTauriRuntime || syncedWindowTheme === theme) return;
  syncedWindowTheme = theme;
  pendingWindowSync = pendingWindowSync
    .then(async () => {
      if (syncedWindowTheme !== theme) return;
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const current = getCurrentWindow();
      await current.setTheme(theme);
      await current.setBackgroundColor(THEME_WINDOW_BACKGROUND[theme]);
    })
    .catch(() => {
      if (syncedWindowTheme === theme) syncedWindowTheme = null;
    });
}

export function applyTheme(theme: ResolvedTheme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = THEME_WINDOW_BACKGROUND[theme];
  syncWindowChrome(theme);
}

/**
 * 同步主题到 DOM：手动模式立即生效；自动模式按系统时间判断，
 * 并定时重新计算，跨过 06:00 / 18:00 时自动切换。
 */
export function useThemeSync(): ResolvedTheme {
  const preference = useAppStore((state) => themePreference(state.settings));
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(preference));

  useEffect(() => {
    const update = () => {
      const next = resolveTheme(preference);
      applyTheme(next);
      setResolved(next);
    };
    update();
    const timer = window.setInterval(update, 15_000);
    return () => window.clearInterval(timer);
  }, [preference]);

  return resolved;
}
