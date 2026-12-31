import { useEffect, useState } from "react";
import { themePreference, useAppStore, type ThemePreference } from "./store";

export type ResolvedTheme = "light" | "dark";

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

export function applyTheme(theme: ResolvedTheme): void {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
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
