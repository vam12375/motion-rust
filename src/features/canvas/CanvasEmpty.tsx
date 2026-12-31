import { Button } from "../../shared/ui/Button";
import { PlusIcon, SparklesIcon } from "../../shared/ui/icons";

export function CanvasEmpty({ onAdd, onSample }: { onAdd: () => void; onSample: () => void }) {
  return (
    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
      <svg viewBox="0 0 280 126" aria-hidden="true" className="w-64 text-accent">
        <defs>
          <linearGradient id="canvas-sky" x2="0" y2="1">
            <stop stopColor="#8797f5" /><stop offset="1" stopColor="#fed6ae" />
          </linearGradient>
          <clipPath id="canvas-frame"><rect x="117" y="34" width="94" height="58" rx="5" /></clipPath>
        </defs>
        <g fill="none" stroke="currentColor" strokeWidth="1.5">
          <path d="M67 33C95 33 85 63 110 63M67 93C95 93 85 63 110 63M218 63h24" />
        </g>
        <g fill="var(--color-panel)" stroke="var(--color-line-strong)">
          <rect x="9" y="16" width="58" height="34" rx="8" />
          <rect x="9" y="76" width="58" height="34" rx="8" />
          <rect x="110" y="27" width="108" height="72" rx="10" stroke="currentColor" />
        </g>
        <path d="M21 28h33M21 34h24M21 40h13" fill="none" stroke="var(--color-fg-subtle)" strokeWidth="2" strokeLinecap="round" />
        <g fill="var(--color-cool)">
          <circle cx="38" cy="88" r="5"/><path d="M29 102a9 7 0 0 1 18 0Z"/>
        </g>
        <g clipPath="url(#canvas-frame)">
          <rect x="117" y="34" width="94" height="58" fill="url(#canvas-sky)"/>
          <circle cx="181" cy="55" r="10" fill="#fff6df"/>
          <path d="M117 76l21-19 16 10 11-5 32 24h-80Z" fill="#7372b7"/>
          <path d="M117 85l14-10 19 4 20-9 10 2 19-16 12-2v40h-94Z" fill="#35386e"/>
        </g>
        <g fill="currentColor">
          <circle cx="67" cy="33" r="3.5"/><circle cx="67" cy="93" r="3.5"/>
          <circle cx="110" cy="63" r="3.5"/><circle cx="218" cy="63" r="3.5"/>
          <rect x="242" y="48" width="30" height="30" rx="9" />
        </g>
        <path d="m254 57 9 6-9 6z" fill="var(--color-accent-ink)"/>
      </svg>
      <h2 className="mt-3 text-xl font-semibold text-fg">从一个节点开始</h2>
      <p className="mt-2 text-[13px] text-fg-muted">双击空白处添加节点，或拖入图片和视频。</p>
      <div className="pointer-events-auto mt-5 flex gap-2.5">
        <Button variant="primary" onClick={onAdd}><PlusIcon className="size-4" />添加节点</Button>
        <Button onClick={onSample}><SparklesIcon className="size-4" />载入示例流程</Button>
      </div>
    </div>
  );
}
