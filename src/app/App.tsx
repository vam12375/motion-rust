import { useEffect } from "react";
import { WelcomePage } from "../features/projects/WelcomePage";
import { AlertIcon, LogoMark, XIcon } from "../shared/ui/icons";
import { useAppStore } from "./store";
import { useThemeSync } from "./theme";
import { Workspace } from "./Workspace";

function SplashScreen() {
  return (
    <div role="status" className="flex h-full flex-col items-center justify-center gap-4 bg-base">
      <LogoMark className="pulse-soft size-12" />
      <div className="text-xl font-bold tracking-tight">Motion Rust</div>
      <span className="text-xs text-fg-subtle">正在打开本地项目库…</span>
    </div>
  );
}

function ErrorBanner({ message, onClose }: { message: string; onClose: () => void }) {
  return (
    <div
      role="alert"
      className="fixed bottom-6 left-1/2 z-[110] flex max-w-xl -translate-x-1/2 items-start gap-3 rounded-xl border border-danger/40 bg-raised px-4 py-3 text-sm text-fg shadow-[var(--shadow-dialog)]"
    >
      <AlertIcon className="mt-0.5 h-4 w-4 shrink-0 text-danger" />
      <span className="max-h-48 overflow-auto break-all leading-relaxed">{message}</span>
      <button
        type="button"
        onClick={onClose}
        className="ml-2 shrink-0 cursor-pointer rounded-full p-1 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
        aria-label="关闭提示"
      >
        <XIcon className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export default function App() {
  const ready = useAppStore((state) => state.ready);
  const currentProject = useAppStore((state) => state.currentProject);
  const error = useAppStore((state) => state.error);
  const clearError = useAppStore((state) => state.clearError);
  const init = useAppStore((state) => state.init);

  useThemeSync();

  useEffect(() => {
    void init();
  }, [init]);

  return (
    <div className="relative h-full">
      {!ready ? (
        <SplashScreen />
      ) : currentProject ? (
        <Workspace />
      ) : (
        <WelcomePage />
      )}
      {error ? <ErrorBanner message={error} onClose={clearError} /> : null}
    </div>
  );
}
