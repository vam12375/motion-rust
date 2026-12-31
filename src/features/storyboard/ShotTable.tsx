import type { Shot } from "../../shared/bridge/storyboard";
import { AssetThumbnail } from "../../shared/ui/AssetThumbnail";
import { StatusBadge } from "../../shared/ui/StatusBadge";
import { ClapperIcon, PencilIcon, TrashIcon } from "../../shared/ui/icons";

export function ShotTable({
  shots,
  selected,
  onSelect,
  onEdit,
  onDelete,
}: {
  shots: Shot[];
  selected: Set<string>;
  onSelect: (shots: Shot[], checked: boolean) => void;
  onEdit: (shot: Shot) => void;
  onDelete: (shot: Shot, label: string) => void;
}) {
  const count = shots.filter((shot) => selected.has(shot.id)).length;
  return (
    <table className="w-full table-fixed text-left text-xs">
      <thead className="border-b border-line bg-base/60 text-fg-muted">
        <tr className="h-10 [&>th]:font-medium">
          <th className="w-11 pl-4">
            <input
              type="checkbox"
              aria-label="全选本组可见镜头"
              ref={(node) => {
                if (node) node.indeterminate = count > 0 && count < shots.length;
              }}
              checked={count === shots.length}
              onChange={(event) => onSelect(shots, event.target.checked)}
              className="block size-4 cursor-pointer accent-accent"
            />
          </th>
          <th>镜头 / 提示词</th>
          <th className="w-16">时长</th>
          <th className="w-16">画幅</th>
          <th className="w-[17%]">模型</th>
          <th className="w-24">状态</th>
          <th className="w-[84px] pr-5 text-right">操作</th>
        </tr>
      </thead>
      <tbody>
        {shots.map((shot) => {
          const checked = selected.has(shot.id);
          const edit = () => onEdit(shot);
          const label = shot.title || "未命名镜头";
          return (
            <tr
              key={shot.id}
              className={
                "border-b border-line transition-colors last:border-b-0 " +
                (checked ? "bg-accent/[0.055]" : "hover:bg-base/70")
              }
            >
              <td className="pl-4">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(event) => onSelect([shot], event.target.checked)}
                  className="block size-4 cursor-pointer accent-accent"
                  aria-label={"选择镜头 " + (shot.title || shot.id.slice(0, 6))}
                />
              </td>
              <td className="py-3.5 pr-5">
                <button
                  type="button"
                  onClick={edit}
                  className="group flex w-full cursor-pointer items-center gap-3 rounded-md text-left"
                >
                  {shot.outputAssetId && (
                    <AssetThumbnail
                      key={shot.outputAssetId}
                      asset={{ id: shot.outputAssetId, name: label }}
                      className="h-10 w-16 shrink-0 rounded-md border border-line bg-base text-fg-subtle"
                      fallback={<ClapperIcon className="size-4" />}
                    />
                  )}
                  <span className="min-w-0">
                    <span
                      className="block truncate text-[13px] font-medium text-fg group-hover:text-accent"
                      title={label}
                    >
                      {label}
                    </span>
                    <span
                      className="mt-1 line-clamp-2 leading-5 wrap-anywhere text-fg-muted"
                      title={shot.prompt}
                    >
                      {shot.prompt || "无提示词"}
                    </span>
                  </span>
                </button>
              </td>
              <td className="num text-fg-muted">{shot.durationSeconds}s</td>
              <td className="num text-fg-muted">{shot.aspectRatio}</td>
              <td className="truncate pr-4 text-fg-muted" title={shot.model}>
                {shot.model}
              </td>
              <td>
                <StatusBadge status={shot.status} />
              </td>
              <td className="pr-3">
                <div className="flex justify-end gap-1">
                  <button
                    type="button"
                    aria-label="编辑镜头"
                    title="编辑镜头"
                    onClick={edit}
                    className="icon-button"
                  >
                    <PencilIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="删除镜头"
                    title="删除镜头"
                    onClick={() => onDelete(shot, label)}
                    className="icon-button hover:bg-danger/10 hover:text-danger"
                  >
                    <TrashIcon className="size-3.5" />
                  </button>
                </div>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
