import { open } from "@tauri-apps/plugin-dialog";
import { invoke } from "./runtime";
import type { Project } from "./types";

/** 取消系统选择器时不提交操作，媒体的读写始终由桌面端完成。 */
async function directory(title: string): Promise<string | null> {
  return open({ directory: true, multiple: false, title });
}

export const transferApi = {
  backup: async (id: string) => {
    const destination = await directory("选择项目备份的保存位置");
    return destination ? invoke<string>("project_backup", { id, destination }) : null;
  },
  restore: async () => {
    const source = await directory("选择包含 motion-project.json 的备份文件夹");
    return source ? invoke<Project>("project_restore", { source }) : null;
  },
  exportAssets: async (projectId: string, ids: string[]) => {
    const destination = await directory("选择素材导出位置");
    return destination ? invoke<string>("assets_export", { projectId, ids, destination }) : null;
  },
};
