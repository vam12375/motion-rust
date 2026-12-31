import type { ReactNode } from "react";
import { PencilIcon, TrashIcon } from "./icons";
import type { LibraryView } from "./LibraryControls";

interface ItemProps {
  view: LibraryView;
  name: string;
  kind: "项目" | "画布";
  preview: ReactNode;
  meta: string;
  badge: string;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  canDelete?: boolean;
  extraAction?: ReactNode;
}

/** 主按钮和管理按钮互为兄弟元素，避免键盘触发编辑时误打开项目。 */
export function LibraryItem({ view, name, kind, preview, meta, badge, onOpen, onEdit, onDelete, extraAction, canDelete = true }: ItemProps) {
  const list = view === "list";
  const edit = kind === "项目" ? "编辑项目" : `重命名画布 ${name}`;
  const remove = kind === "项目" ? "删除项目" : `删除画布 ${name}`;
  return (
    <article className={`surface group relative flex min-w-0 transition-[box-shadow,border-color] hover:border-accent/40 hover:shadow-[var(--shadow-card-hover)] ${list ? "items-center gap-4 p-2.5 pr-4" : "flex-col"}`}>
      <div aria-hidden="true" className={`relative flex shrink-0 items-center justify-center overflow-hidden bg-elevated ${list ? "h-11 w-19 rounded-md" : "aspect-[2.05] w-full rounded-t-[11px] border-b border-line"}`}>
        {preview}
      </div>
      <div className={`flex min-w-0 flex-1 items-center gap-2 ${list ? "" : "p-3.5"}`}>
        <div className={`min-w-0 flex-1 ${list ? "flex items-center gap-5" : "space-y-1"}`}>
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
            <button
              type="button" title={name} aria-label={`打开${kind} ${name}`} onClick={onOpen}
              className="block w-full cursor-pointer truncate text-left outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-2 focus-visible:after:ring-accent"
            >{name}</button>
          </h2>
          <p className="num flex items-center gap-2 truncate text-xs text-fg-subtle">
            <span className="shrink-0">{badge}</span>
            <span aria-hidden="true" className="size-0.5 shrink-0 rounded-full bg-fg-subtle" />
            <span className="truncate">{meta}</span>
          </p>
        </div>
        <div className="relative flex shrink-0">
          {extraAction}
          <button type="button" className="icon-button" aria-label={edit} title={edit} onClick={onEdit}>
            <PencilIcon className="size-3.5" />
          </button>
          <button type="button" className="icon-button hover:bg-danger/10 hover:text-danger" aria-label={remove}
            disabled={!canDelete} title={canDelete ? remove : "至少保留一个画布"} onClick={onDelete}>
            <TrashIcon className="size-3.5" />
          </button>
        </div>
      </div>
    </article>
  );
}

export function LibraryItems({ view, children }: { view: LibraryView; children: ReactNode }) {
  return (
    <div className={view === "list" ? "grid grid-cols-1 gap-2" : "grid grid-cols-[repeat(auto-fill,minmax(min(292px,100%),1fr))] gap-4"}>
      {children}
    </div>
  );
}
