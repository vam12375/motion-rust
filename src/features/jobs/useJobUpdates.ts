import { useEffect } from "react";
import { onJobsChanged } from "../../shared/bridge/jobs";

/** 同一项目的批量进度事件合并刷新，避免每次进度变化都重载整张列表。 */
export function useJobUpdates(projectId: string, refresh: () => void, delay = 250) {
  useEffect(() => {
    if (!projectId) return;
    let disposed = false;
    let timer: number | undefined;
    let unlisten: (() => void) | undefined;
    onJobsChanged((payload) => {
      if (disposed || payload.projectId !== projectId || timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        refresh();
      }, delay);
    })
      .then((unsubscribe) => {
        if (disposed) unsubscribe();
        else unlisten = unsubscribe;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      unlisten?.();
    };
  }, [projectId, refresh, delay]);
}
