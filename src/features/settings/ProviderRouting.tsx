import { useState } from "react";
import { gatewayApi, modelFields, type Capability, type GatewayDirectory, type GatewayPublicConfig } from "../../shared/bridge/gateway";
import { errorMessage } from "../../shared/format";
import { Button } from "../../shared/ui/Button";
import { Dialog } from "../../shared/ui/Dialog";
import { Field } from "../../shared/ui/Field";
import { Select } from "../../shared/ui/Select";
import { ImageIcon, PlusIcon, TrashIcon, TypeIcon, VideoIcon } from "../../shared/ui/icons";

const capabilities = [
  { key: "openai", label: "OpenAI 文本", Icon: TypeIcon },
  { key: "anthropic", label: "Anthropic 文本", Icon: TypeIcon },
  { key: "image", label: "图片生成", Icon: ImageIcon },
  { key: "video", label: "视频生成", Icon: VideoIcon },
] as const;

type Action = { type: "add" } | { type: "remove" } | { type: "switch"; to: GatewayPublicConfig };

export function ProviderRouting({ directory, selected, onChange, disabled, changed }: {
  directory: GatewayDirectory;
  selected: GatewayPublicConfig;
  onChange: (directory: GatewayDirectory, selected: GatewayPublicConfig) => void;
  disabled: boolean;
  changed: boolean;
}) {
  const [action, setAction] = useState<Action | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const { providers, routes } = directory;
  const locked = disabled || busy;
  const used = capabilities.filter(({ key }) => routes[key] === selected.id);

  async function route(key: Capability, id: string) {
    if (id === routes[key]) return;
    const next = { ...routes, [key]: id };
    setBusy(true);
    setError("");
    try {
      await gatewayApi.setRoutes(next);
      onChange({ providers, routes: next }, selected);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  function choose(next: Action) {
    setError("");
    if (next.type === "switch" && !changed) onChange(directory, next.to);
    else setAction(next);
  }

  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    setError("");
    try {
      if (action.type === "add") {
        const provider = await gatewayApi.setConfig({ id: "", displayName: name.trim(), baseUrl: url.trim() });
        onChange({ routes, providers: [...providers, provider] }, provider);
        setName("");
        setUrl("");
      } else if (action.type === "remove") {
        await gatewayApi.remove(selected.id);
        const remaining = providers.filter((provider) => provider.id !== selected.id);
        onChange({ routes, providers: remaining }, remaining[0]);
      } else onChange(directory, action.to);
      setAction(null);
    } catch (err) { setError(errorMessage(err)); }
    finally { setBusy(false); }
  }

  function close() {
    if (!busy) { setAction(null); setError(""); }
  }
  return (
    <section className="surface">
      <div className="flex items-center justify-between gap-3 px-5 pt-4">
        <h2 className="text-[15px] font-semibold">默认供应商</h2>
        <span className="text-xs text-fg-subtle">选择后自动保存，已指定供应商的节点保留原设置。</span>
      </div>
      <div className="grid grid-cols-2 gap-4 px-5 py-4 lg:grid-cols-4">
        {capabilities.map(({ key, label, Icon }) => {
          const provider = providers.find((item) => item.id === routes[key]);
          const model = provider?.[modelFields[key]];
          return <div key={key} className="min-w-0">
            <div className="mb-2 flex items-center gap-1.5 text-[13px] font-medium"><Icon className="size-4 text-accent" />{label}</div>
            <Select aria-label={label + "默认供应商"} disabled={locked} value={routes[key]} onChange={(id) => void route(key, id)}
              options={providers.map((item) => ({ value: item.id, label: item.displayName,
                description: item[modelFields[key]] || "未配置模型" }))} />
            <div className="mt-1.5 truncate text-xs text-fg-subtle" title={model}>{model || "未配置模型"}{model && !provider?.hasKey ? " · 缺少密钥" : ""}</div>
          </div>;
        })}
      </div>
      <div className="flex items-center gap-3 border-t border-line bg-base/40 px-5 py-3">
        <h3 className="shrink-0 text-[13px] font-semibold">管理供应商</h3>
        <Select className="max-w-64" aria-label="编辑供应商" disabled={locked} value={selected.id}
          onChange={(id) => {
            const to = providers.find((item) => item.id === id);
            if (to && id !== selected.id) choose({ type: "switch", to });
          }} options={providers.map((provider) => ({ value: provider.id, label: provider.displayName, description: provider.baseUrl }))} />
        <Button size="sm" disabled={locked} onClick={() => choose({ type: "add" })}><PlusIcon className="size-4" />添加供应商</Button>
        {selected.id !== "tokon" && <Button className="ml-auto text-danger" size="sm" variant="ghost" disabled={locked} onClick={() => choose({ type: "remove" })}>
          <TrashIcon className="size-4" />删除供应商
        </Button>}
      </div>
      {!action && error && <p role="alert" className="px-5 pb-3 text-xs text-danger">{error}</p>}
      <Dialog open={!!action} onClose={close} title={action?.type === "add" ? "添加供应商" : action?.type === "remove" ? "删除供应商" : "放弃未保存的更改？"}
        footer={<>
          <Button variant="ghost" disabled={busy} onClick={close}>取消</Button>
          <Button variant={action?.type === "remove" ? "danger" : "primary"} disabled={busy || (action?.type === "remove" && !!used.length) || (action?.type === "add" && (!url.trim() || !name.trim()))} onClick={() => void confirm()}>
            {action?.type === "add" ? "添加并配置" : action?.type === "remove" ? "确认删除" : "放弃并切换"}
          </Button>
        </>}>
        <div className="space-y-4 text-[13px] leading-5 text-fg-muted">
          {action?.type === "add" ? <>
            <Field label="供应商名称"><input className="input" autoFocus maxLength={60} value={name} placeholder="例如：影像工作室" onChange={(event) => setName(event.target.value)} /></Field>
            <Field label="Base URL" description="添加后可填写独立密钥和模型，再为需要的任务选择此供应商。"><input className="input" value={url} placeholder="https://api.example.com" onChange={(event) => setUrl(event.target.value)} /></Field>
          </> : action?.type === "remove" ? <p>{used.length ? "请先为以下任务更换默认供应商，再删除此连接。" + used.map((item) => item.label).join("、") : "将从本机移除「" + selected.displayName + "」的配置和密钥，使用它的节点需要重新选择供应商。"}</p> : null}
          {changed && <p>继续将放弃「{selected.displayName}」中尚未保存的更改。</p>}
          {error && <p role="alert" className="text-danger">{error}</p>}
        </div>
      </Dialog>
    </section>
  );
}
