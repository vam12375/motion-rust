import { useState } from "react";
import { CommandLauncher } from "../../app/CommandLauncher";
import { defaultAspectRatio, useAppStore } from "../../app/store";
import hero from "../../assets/afterglow.webp";
import type { Project } from "../../shared/bridge/types";
import { formatDateTime } from "../../shared/format";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { Button } from "../../shared/ui/Button";
import { SearchInput, ViewSwitch, type LibraryView } from "../../shared/ui/LibraryControls";
import { LibraryItem, LibraryItems } from "../../shared/ui/LibraryItem";
import { ThemeSwitch } from "../../shared/ui/ThemeSwitch";
import { ArrowLeftIcon, DownloadIcon, UploadIcon, DriveIcon, FrameIcon, LogoMark, PlusIcon, SettingsIcon } from "../../shared/ui/icons";
import { SettingsPage } from "../settings/SettingsPage";
import { DeleteProjectDialog } from "./DeleteProjectDialog";
import { ProjectFormDialog } from "./ProjectFormDialog";
import { ProjectTransfer } from "./ProjectTransfer";
import { StartOptions, type StartMode } from "./StartOptions";

function ProjectCover({ project }: { project: Project }) {
  const hue = [...project.id].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % 360;
  const fallback = (
    <div className="grid-paper flex size-full items-center justify-center"
      style={{ backgroundColor: `color-mix(in srgb, hsl(${hue} 75% 62%) 15%, var(--color-panel))` }}>
      <FrameIcon className="size-[26%] text-fg-muted" />
    </div>
  );
  return project.coverAssetId ? (
    <AssetThumbnail asset={{ id: project.coverAssetId, name: project.name }} className="size-full" fallback={fallback} />
  ) : fallback;
}

export function WelcomePage() {
  const projects = useAppStore((state) => state.projects);
  const defaultRatio = useAppStore((state) => defaultAspectRatio(state.settings));
  const openProject = useAppStore((state) => state.openProject);
  const createProject = useAppStore((state) => state.createProject);
  const updateProject = useAppStore((state) => state.updateProject);
  const deleteProject = useAppStore((state) => state.deleteProject);
  const setSection = useAppStore((state) => state.setSection);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [start, setStart] = useState<StartMode | null>(null);
  const [editing, setEditing] = useState<Project | null>(null);
  const [deleting, setDeleting] = useState<Project | null>(null);
  const [transfer, setTransfer] = useState<Project | "restore" | null>(null);
  const [view, setView] = useState<LibraryView>("grid");
  const [query, setQuery] = useState("");
  const empty = projects.length === 0;
  const visible = projects.filter((project) => project.name.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="flex h-full flex-col bg-base">
      <header className="shrink-0 border-b border-line bg-panel">
        <div className="mx-auto flex h-[68px] max-w-[1504px] items-center justify-between px-[5%]">
          <div className="flex items-center gap-2.5">
            <LogoMark className="size-8" />
            <span className="text-[21px] font-bold tracking-[-0.045em]">Motion Rust</span>
            <span className="mx-2 h-4 w-px bg-line-strong" />
            <span className="text-sm font-medium text-fg-muted">{settingsOpen ? "设置" : "项目库"}</span>
          </div>
          <div className="flex items-center gap-4">
            <CommandLauncher library={{
              onCreate: () => setStart("canvas"),
              settingsOpen,
              toggleSettings: () => setSettingsOpen(!settingsOpen),
            }} />
            {settingsOpen ? (
              <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(false)}><ArrowLeftIcon className="size-4" />返回项目库</Button>
            ) : (
              <>
                <span className="flex items-center gap-1.5 text-[13px] text-fg-subtle"><DriveIcon className="size-4" />本地存储</span>
                <ThemeSwitch />
                <button type="button" aria-label="设置" title="设置" className="icon-button" onClick={() => setSettingsOpen(true)}>
                  <SettingsIcon className="size-4.5" />
                </button>
              </>
            )}
          </div>
        </div>
      </header>
      {settingsOpen ? (
        <main className="min-h-0 flex-1 overflow-y-auto"><SettingsPage /></main>
      ) : (
        <main className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-[1504px] px-[5%] pt-[clamp(24px,4vh,52px)] pb-10">
            <div className={`relative isolate flex flex-col items-start justify-center overflow-hidden rounded-[20px] bg-[#161a3f] px-[5%] text-white ${empty ? "h-[clamp(284px,40vh,416px)]" : "h-[clamp(190px,28vh,304px)]"}`}>
              <img src={hero} alt="" className="absolute inset-0 -z-10 size-full object-cover object-[70%_55%]" />
              <div className="flex items-center gap-3 font-mono text-[11px] font-medium tracking-[.16em] text-[#d1d7ff]"><span className="h-px w-6 bg-current" />AI VIDEO STUDIO</div>
              <h1 className={`mt-3 font-semibold tracking-tight ${empty ? "text-[clamp(32px,3.2vw,48px)]" : "text-3xl"}`}>
                {empty ? "创建你的第一个项目" : "视频创作工作台"}
              </h1>
              {empty && <p className="mt-2 text-[15px] leading-6 text-[#e0e3ff]">从构思、分镜到剪辑，在这里完成你的短片。</p>}
              <div className={"flex items-center gap-4 " + (empty ? "mt-7" : "mt-5")}>
                <button type="button" className="flex h-10 cursor-pointer items-center gap-2 rounded-[9px] bg-white px-5 text-sm font-semibold text-[#1a1e39] shadow-sm transition hover:-translate-y-0.5 hover:bg-[#edefff] focus-visible:outline-white active:translate-y-0" onClick={() => setStart("canvas")}>
                  <PlusIcon className="size-4.5" />新建项目
                </button>
                <button type="button" onClick={() => setTransfer("restore")}
                  className="flex h-10 cursor-pointer items-center gap-2 rounded-[9px] border border-white/40 bg-black/15 px-4 text-sm font-medium text-white backdrop-blur-sm hover:bg-white/15">
                  <UploadIcon className="size-4" />从备份恢复
                </button>
              </div>
            </div>
            {empty ? <StartOptions onStart={setStart} /> : (
              <section className="mt-8">
                <div className="mb-5 flex items-center justify-between gap-4">
                  <h2 className="flex items-center gap-2 text-lg font-semibold">我的项目 <span className="num rounded-md bg-elevated px-2 text-xs leading-5 text-fg-muted">{projects.length}</span></h2>
                  <div className="flex items-center gap-3">
                    <SearchInput value={query} onChange={setQuery} placeholder="搜索项目" />
                    <ViewSwitch value={view} onChange={setView} />
                  </div>
                </div>
                {visible.length ? (
                  <LibraryItems view={view}>
                    {visible.map((project) => (
                      <LibraryItem
                        key={project.id} view={view} name={project.name} kind="项目" badge={project.aspectRatio}
                        meta={`更新于 ${formatDateTime(project.updatedAt)}`} preview={<ProjectCover project={project} />}
                        extraAction={<button type="button" className="icon-button" title="备份项目" aria-label={"备份项目 " + project.name} onClick={() => setTransfer(project)}>
                          <DownloadIcon className="size-3.5" />
                        </button>}
                        onOpen={() => void openProject(project.id)} onEdit={() => setEditing(project)} onDelete={() => setDeleting(project)}
                      />
                    ))}
                  </LibraryItems>
                ) : (
                  <div className="py-14 text-center text-sm text-fg-muted">没有找到匹配的项目 <Button variant="ghost" size="sm" onClick={() => setQuery("")}>显示全部</Button></div>
                )}
              </section>
            )}
          </div>
        </main>
      )}
      <ProjectFormDialog open={start !== null} mode="create" defaultAspectRatio={defaultRatio}
        onClose={() => setStart(null)}
        onSubmit={async (input) => {
          const created = await createProject(input);
          if (created && start) setSection(start);
          return created;
        }}
      />
      <ProjectFormDialog open={!!editing} mode="edit" initial={editing} defaultAspectRatio={defaultRatio}
        onClose={() => setEditing(null)} onSubmit={async (input) => editing ? updateProject(editing.id, input) : false} />
      {transfer && <ProjectTransfer project={transfer === "restore" ? null : transfer} onClose={() => setTransfer(null)} />}
      <DeleteProjectDialog project={deleting} onClose={() => setDeleting(null)} onConfirm={deleteProject} />
    </div>
  );
}
