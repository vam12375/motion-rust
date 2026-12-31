import { createContext, useContext, useId, useLayoutEffect, type ComponentType } from "react";

export interface PageCommand {
  label: string;
  Icon: ComponentType<{ className?: string }>;
  terms?: string;
  detail?: string;
  run: () => void;
  disabled?: boolean;
}

export const PageCommands = createContext<Map<string, PageCommand[]> | null>(null);

/** 只为当前挂载的页面和工具注册命令。面板在打开时读取，编辑过程中无需重绘侧栏。 */
export function usePageCommands(commands: PageCommand[]) {
  const registry = useContext(PageCommands);
  const id = useId();
  useLayoutEffect(() => {
    if (!registry) return;
    registry.set(id, commands);
    return () => { registry.delete(id); };
  }, [registry, id, commands]);
}
