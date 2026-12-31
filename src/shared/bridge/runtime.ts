import {
  convertFileSrc as tauriConvertFileSrc,
  invoke as tauriInvoke,
} from "@tauri-apps/api/core";
import { listen as tauriListen, type UnlistenFn } from "@tauri-apps/api/event";
import { open as tauriOpen } from "@tauri-apps/plugin-dialog";

export const isTauriRuntime =
  typeof window !== "undefined" &&
  typeof (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ !==
    "undefined";

/**
 * 浏览器模式（Vite 开发服务器或 VITE_BROWSER_MOCK=1）使用内存 Mock 后端。
 * 桌面运行时始终走真实 Tauri IPC。
 */
export function browserMockEnabled(): boolean {
  return (
    !isTauriRuntime &&
    (import.meta.env.DEV || import.meta.env.VITE_BROWSER_MOCK === "1")
  );
}

type MockModule = typeof import("./browserMock");
let mockModule: Promise<MockModule> | null = null;
function loadMock(): Promise<MockModule> {
  mockModule ??= import("./browserMock");
  return mockModule;
}

export async function invoke<T>(
  cmd: string,
  args?: Record<string, unknown>,
): Promise<T> {
  if (!browserMockEnabled()) {
    return tauriInvoke<T>(cmd, args);
  }
  const mod = await loadMock();
  return mod.handleCommand<T>(cmd, args ?? {});
}

export function listen<T>(
  event: string,
  handler: (payload: T) => void,
): Promise<UnlistenFn> {
  if (!browserMockEnabled()) {
    return tauriListen<T>(event, (e) => handler(e.payload));
  }
  return loadMock().then((mod) => mod.listen(event, handler));
}

export function convertFileSrc(path: string): string {
  if (!browserMockEnabled()) return tauriConvertFileSrc(path);
  return path;
}

export async function pickFiles(filters: {
  name: string;
  extensions: string[];
}[]): Promise<string[]> {
  if (!browserMockEnabled()) {
    const selected = await tauriOpen({
      multiple: true,
      directory: false,
      filters,
    });
    if (!selected) return [];
    return Array.isArray(selected) ? selected : [selected];
  }

  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.style.display = "none";
    input.dataset.testid = "browser-mock-file-input";
    input.addEventListener("change", () => {
      const names = Array.from(input.files ?? []).map((file) => file.name);
      input.remove();
      resolve(names);
    });
    input.addEventListener("cancel", () => {
      input.remove();
      resolve([]);
    });
    document.body.appendChild(input);
    input.click();
  });
}

/** 监听系统文件拖入窗口（Tauri 使用 webview 拖拽事件；浏览器模式由 DOM drop 处理）。 */
export async function listenFileDrop(
  handler: (paths: string[], clientX: number, clientY: number) => void,
): Promise<() => void> {
  if (browserMockEnabled()) {
    return () => {};
  }
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  return getCurrentWebview().onDragDropEvent((event) => {
    if (event.payload.type === "drop") {
      const scale = window.devicePixelRatio || 1;
      handler(
        event.payload.paths,
        event.payload.position.x / scale,
        event.payload.position.y / scale,
      );
    }
  });
}
