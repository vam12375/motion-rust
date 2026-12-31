import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";

const SHORTCUT_GROUPS: Array<{ group: string; items: Array<[string, string]> }> = [
  {
    group: "编辑",
    items: [
      ["⌘/Ctrl + Z", "撤销"],
      ["⇧⌘/Ctrl + Z · Ctrl + Y", "重做"],
      ["⌘/Ctrl + C", "复制选中节点"],
      ["⌘/Ctrl + V", "粘贴节点"],
      ["⌘/Ctrl + G", "编组选中节点（多选后工具栏可网格排列 / 左齐 / 顶齐）"],
      ["⇧⌘/Ctrl + G", "取消编组"],
      ["Delete / Backspace", "删除选中节点"],
    ],
  },
  {
    group: "画布",
    items: [
      ["双击空白处", "打开快速添加节点菜单"],
      ["右键空白处", "添加节点 / 上传 / 粘贴"],
      ["右键节点", "复制 / 创建副本（保留连线） / 删除"],
      ["拖拽空白处", "平移画布（大图模式）"],
      ["滚轮 / 触控板", "缩放画布"],
      ["Esc", "关闭菜单或弹窗"],
    ],
  },
];

export function KeyboardShortcutsDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title="快捷键与画布操作"
      description="画布与主流 AI 画布产品保持一致的双击 / 右键 / 拖拽交互。"
      onClose={onClose}
      widthClass="max-w-xl"
      footer={
        <Button variant="primary" onClick={onClose}>
          知道了
        </Button>
      }
    >
      <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
        {SHORTCUT_GROUPS.map((group) => (
          <div key={group.group}>
            <div className="eyebrow">{group.group}</div>
            <dl className="mt-2 space-y-2">
              {group.items.map(([keys, description]) => (
                <div
                  key={keys}
                  className="flex items-start justify-between gap-3 text-xs"
                >
                  <dt className="chip shrink-0 bg-base/70 text-fg-muted">
                    {keys}
                  </dt>
                  <dd className="text-right leading-relaxed text-fg-muted">{description}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
