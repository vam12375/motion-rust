import { themePreference, useAppStore } from "../../app/store";
import { AutoThemeIcon, MoonIcon, SunIcon } from "./icons";

export const THEME_OPTIONS = [
  { value: "auto", label: "自动", Icon: AutoThemeIcon },
  { value: "light", label: "日间", Icon: SunIcon },
  { value: "dark", label: "夜间", Icon: MoonIcon },
] as const;

export function ThemeSwitch() {
  const preference = useAppStore((s) => themePreference(s.settings));
  const setSetting = useAppStore((s) => s.setSetting);
  return (
    <div role="group" aria-label="切换外观" className="flex items-center gap-0.5 rounded-full border border-line bg-base p-0.5">
      {THEME_OPTIONS.map(({ value, label, Icon }) => (
        <button
          key={value} type="button" aria-label={`${label}模式`}
          aria-pressed={preference === value} title={value === "auto" ? "按本地时间自动切换" : `${label}模式`}
          className="icon-button size-7 rounded-full aria-pressed:bg-raised aria-pressed:text-accent aria-pressed:shadow-sm"
          onClick={() => void setSetting("theme", value)}
        >
          <Icon className="size-4" />
        </button>
      ))}
    </div>
  );
}
