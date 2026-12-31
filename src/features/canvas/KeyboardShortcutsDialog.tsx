import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";

export function KeyboardShortcutsDialog({
  open,
  onClose,
  large = false,
}: {
  open: boolean;
  onClose: () => void;
  large?: boolean;
}) {
  const mod = navigator.platform.startsWith("Mac") ? "⌘" : "Ctrl";
  const groups = [
    {
      title: "编辑节点",
      items: [
        ["撤销", mod + " Z"],
        ["重做", "Shift " + mod + " Z"],
        ...(!large ? [
          ["复制", mod + " C"],
          ["粘贴", mod + " V"],
          ["编组", mod + " G"],
          ["取消编组", "Shift " + mod + " G"],
        ] : []),
        ["删除", "Delete / Backspace"],
      ],
    },
    {
      title: "画布操作",
      items: [
        ["添加节点", "双击空白处"],
        ["快捷菜单", "右键空白处"],
        ...(!large ? [["复制或删除", "右键节点"]] : []),
        ["框选工具", "M / Shift + 拖动"],
        ["节点吸附", "S"],
        ["暂时关闭吸附", "Alt + 拖动"],
        ["平移", "拖动空白处"],
        ["缩放", "滚轮 / 触控板"],
        ["切换侧边栏", mod + " B"],
        ["全局命令面板", mod + " K"],
        ["关闭弹窗", "Esc"],
      ],
    },
  ];
  return (
    <Dialog
      open={open}
      title="快捷键与画布操作"
      onClose={onClose}
      widthClass="max-w-xl"
      footer={<Button variant="primary" onClick={onClose}>知道了</Button>}
    >
      <div className="grid grid-cols-2 gap-7">
        {groups.map(({title, items}) => (
          <div key={title}>
            <div className="mb-2 text-[13px] font-semibold text-fg">{title}</div>
            <dl className="divide-y divide-line">
              {items.map(([label, keys]) => (
                <div key={label} className="flex h-10 items-center justify-between gap-2 text-xs text-fg-muted">
                  <dt>{label}</dt>
                  <dd><kbd className="chip bg-base">{keys}</kbd></dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
