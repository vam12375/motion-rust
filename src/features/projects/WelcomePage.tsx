import { useState } from "react";
import { defaultAspectRatio, useAppStore } from "../../app/store";
import { aspectRatioValue, type Project } from "../../shared/bridge/types";
import { formatDateTime } from "../../shared/format";
import { useReveal } from "../../shared/motion";
import { Button } from "../../shared/ui/Button";
import { CropMarks } from "../../shared/ui/CropMarks";
import {
  FolderIcon,
  LogoMark,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from "../../shared/ui/icons";
import { DeleteProjectDialog } from "./DeleteProjectDialog";
import { ProjectFormDialog } from "./ProjectFormDialog";

function Perforations() {
  return (
    <div
      className="flex items-center justify-between px-2.5 py-1.5"
      aria-hidden="true"
    >
      {Array.from({ length: 14 }).map((_, index) => (
        <span
          key={index}
          className="h-1.5 w-2.5 rounded-[2px] bg-base shadow-[inset_0_1px_0_var(--perf-shadow)]"
        />
      ))}
    </div>
  );
}

function WelcomeEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <div
      data-reveal
      className="grid-paper relative mt-8 flex min-h-[420px] flex-col items-center justify-center overflow-hidden rounded-2xl border border-dashed border-line-strong px-8 text-center"
    >
      <CropMarks className="border-line-strong" />
      <div className="flex h-16 w-16 items-center justify-center rounded-2xl border border-accent/30 bg-accent/10 text-accent">
        <FolderIcon className="h-7 w-7" />
      </div>
      <div className="mt-6 font-display text-4xl italic leading-none text-fg">
        Empty reel
      </div>
      <p className="mt-4 max-w-sm text-sm leading-7 text-fg-muted">
        新建一个项目，开始整理创意、角色、场景与分镜。项目数据与素材默认保存在本机。
      </p>
      <Button variant="primary" className="mt-7" onClick={onCreate}>
        <PlusIcon className="h-4 w-4" />
        新建第一个项目
      </Button>
    </div>
  );
}

function ProjectCard({
  project,
  index,
  onOpen,
  onEdit,
  onDelete,
}: {
  project: Project;
  index: number;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <article
      data-reveal
      onClick={onOpen}
      className="group relative flex cursor-pointer flex-col overflow-hidden rounded-2xl border border-line bg-panel transition-[border-color,transform,box-shadow] duration-300 hover:-translate-y-1 hover:border-accent/45 hover:shadow-[var(--shadow-card-hover)]"
    >
      <Perforations />

      <div className="grid-paper relative mx-2.5 flex h-36 items-center justify-center overflow-hidden rounded-lg border border-line/70 bg-base">
        <CropMarks className="border-accent/40 opacity-0 transition-opacity duration-300 group-hover:opacity-100" />
        <div
          className="flex items-center justify-center rounded-sm border border-accent/45 bg-accent/[0.07] transition-transform duration-500 group-hover:scale-[1.05]"
          style={{
            aspectRatio: aspectRatioValue(project.aspectRatio),
            height: "58%",
          }}
        >
          <PlayIcon className="h-3.5 w-3.5 text-accent/80" />
        </div>
        <span className="num absolute left-2.5 top-2 font-mono text-[10px] tracking-[0.12em] text-fg-subtle">
          {String(index + 1).padStart(2, "0")}
        </span>
        <span className="chip border-line bg-panel/80 text-fg-muted backdrop-blur-sm">
          {project.aspectRatio}
        </span>
        <span className="absolute bottom-2 left-2.5 font-mono text-[10px] uppercase tracking-[0.14em] text-accent opacity-0 transition-opacity duration-300 group-hover:opacity-100">
          打开 →
        </span>
      </div>

      <Perforations />

      <div className="flex flex-1 flex-col gap-2.5 px-4 pb-4 pt-1">
        <h2 className="truncate text-sm font-medium text-fg">{project.name}</h2>
        <div className="flex items-center justify-between gap-2">
          <p className="meta-text num text-fg-subtle">
            更新于 {formatDateTime(project.updatedAt)}
          </p>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              aria-label="编辑项目"
              onClick={(event) => {
                event.stopPropagation();
                onEdit();
              }}
              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-fg"
            >
              <PencilIcon className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              aria-label="删除项目"
              onClick={(event) => {
                event.stopPropagation();
                onDelete();
              }}
              className="cursor-pointer rounded-full p-1.5 text-fg-subtle transition-colors hover:bg-elevated hover:text-danger"
            >
              <TrashIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

export function WelcomePage() {
  const projects = useAppStore((state) => state.projects);
  const defaultRatio = useAppStore((state) => defaultAspectRatio(state.settings));
  const openProject = useAppStore((state) => state.openProject);
  const createProject = useAppStore((state) => state.createProject);
  const updateProject = useAppStore((state) => state.updateProject);
  const deleteProject = useAppStore((state) => state.deleteProject);

  const rootRef = useReveal<HTMLDivElement>();

  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);

  return (
    <div ref={rootRef} className="app-atmosphere relative flex h-full flex-col overflow-hidden bg-base">
      <header className="relative z-10 flex shrink-0 items-center justify-between px-10 pb-6 pt-7">
        <div data-reveal className="flex items-center gap-3">
          <LogoMark className="logo-glow h-10 w-10" />
          <div>
            <div className="font-display text-[26px] italic leading-none tracking-tight text-fg">
              Motion Rust
            </div>
            <div className="mt-1.5 font-mono text-[10px] uppercase tracking-[0.2em] text-fg-subtle">
              Local AI video workbench
            </div>
          </div>
        </div>
        <div data-reveal>
          <Button variant="primary" onClick={() => setCreateOpen(true)}>
            <PlusIcon className="h-4 w-4" />
            新建项目
          </Button>
        </div>
      </header>

      <main className="relative z-10 min-h-0 flex-1 overflow-y-auto px-10 pb-12">
        <div className="mx-auto max-w-6xl">
          <div className="flex items-end justify-between gap-6 border-b border-line pb-6">
            <div>
              <div data-reveal className="eyebrow">
                Project library / 本地项目
              </div>
              <h1
                data-reveal
                className="mt-3 text-[28px] font-semibold tracking-tight text-fg"
              >
                你的项目
              </h1>
              <p data-reveal className="mt-2 text-sm text-fg-muted">
                创意、角色、分镜与生成任务都保存在这台电脑上。
              </p>
            </div>
            <div data-reveal className="flex items-end gap-3 pb-1">
              <span className="font-display text-[64px] leading-[0.8] text-fg">
                {String(projects.length).padStart(2, "0")}
              </span>
              <span className="pb-1 font-mono text-[10px] uppercase leading-relaxed tracking-[0.16em] text-fg-subtle">
                local
                <br />
                reels
              </span>
            </div>
          </div>

          {projects.length === 0 ? (
            <WelcomeEmpty onCreate={() => setCreateOpen(true)} />
          ) : (
            <div className="mt-8 grid grid-cols-1 gap-5 sm:grid-cols-2 xl:grid-cols-3">
              {projects.map((project, index) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  index={index}
                  onOpen={() => void openProject(project.id)}
                  onEdit={() => setEditing(project)}
                  onDelete={() => setDeleting(project)}
                />
              ))}
            </div>
          )}
        </div>
      </main>

      <ProjectFormDialog
        open={createOpen}
        mode="create"
        defaultAspectRatio={defaultRatio}
        onClose={() => setCreateOpen(false)}
        onSubmit={createProject}
      />

      <ProjectFormDialog
        open={editing !== null}
        mode="edit"
        initial={
          editing
            ? { name: editing.name, aspectRatio: editing.aspectRatio }
            : null
        }
        defaultAspectRatio={defaultRatio}
        onClose={() => setEditing(null)}
        onSubmit={async (input) =>
          editing ? updateProject(editing.id, input) : false
        }
      />

      <DeleteProjectDialog
        project={deleting}
        onClose={() => setDeleting(null)}
        onConfirm={deleteProject}
      />
    </div>
  );
}
