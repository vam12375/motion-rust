import { ChevronRightIcon } from "../../shared/ui/icons";

export type StartMode = "canvas" | "storyboard" | "assets";

const starts = [
  { id: "canvas", title: "自由画布", description: "连接文字、图片与视频节点", color: "#6b63ec" },
  { id: "storyboard", title: "分镜脚本", description: "按场景组织镜头与提示词", color: "#138f8d" },
  { id: "assets", title: "素材导入", description: "从本地素材开始剪辑", color: "#dd7743" },
] as const;

function Illustration({ mode }: { mode: StartMode }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 240 100" className="h-26 w-full transition-transform duration-300 group-hover:-translate-y-1" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
      {mode === "canvas" && (
        <>
          <path d="M68 32C98 32 75 54 101 54M134 54C168 54 147 31 174 31M134 54C162 54 146 80 176 80" />
          <g fill="var(--color-panel)">
            <rect x="31" y="17" width="37" height="30" rx="6" />
            <rect x="171" y="16" width="37" height="30" rx="6" />
            <circle cx="179" cy="80" r="5" />
          </g>
          <path d="M43 29v-3h13v3m-6.5-3v12m-3 0h6M172 40l10-11 9 9 5-5 11 10" />
          <circle cx="197" cy="25" r="2" fill="currentColor" />
          <rect x="94" y="34" width="46" height="40" rx="8" fill="currentColor" />
          <path d="m112 46 13 8-13 8Z" fill="white" stroke="white" />
        </>
      )}
      {mode === "storyboard" && (
        <>
          {[-1, 1, 0].map((i) => (
            <g key={i} transform={`translate(${120 + i * 50} ${49 + Math.abs(i) * 7}) rotate(${i * 10})`}>
              <rect x="-33" y="-29" width="66" height="58" rx="6" fill="var(--color-panel)" />
              <rect x="-26" y="-22" width="52" height="31" rx="3" fill="currentColor" fillOpacity={i ? .12 : 1} />
              <path d="M-25 4l14-13 12 11 7-7 16 11" stroke={i ? "currentColor" : "white"} />
              <circle cx="13" cy="-13" r="3" fill={i ? "currentColor" : "white"} stroke="none" />
              <path d="M-24 16H3m-27 5H-7" />
            </g>
          ))}
        </>
      )}
      {mode === "assets" && (
        <>
          <path d="M67 70V27q0-6 6-6h25l9 8h58q6 0 6 6v35Z" fill="currentColor" fillOpacity=".2" />
          <g transform="rotate(12 136 38)">
            <rect x="104" y="12" width="65" height="47" rx="5" fill="var(--color-panel)" />
            <path d="M110 41l17-15 21 21" /><circle cx="153" cy="23" r="4" fill="currentColor" />
          </g>
          <path d="M57 45q-1-6 6-6h113q6 0 5 6l-8 33q-1 5-6 5H71q-5 0-6-5Z" fill="currentColor" />
          <path d="M119 71V51m-8 8 8-8 8 8" stroke="white" strokeWidth="2.5" />
        </>
      )}
    </svg>
  );
}

export function StartOptions({ onStart }: { onStart: (mode: StartMode) => void }) {
  return (
    <section className="mt-8">
      <h2 className="mb-4 text-lg font-semibold">快速开始</h2>
      <div className="grid grid-cols-3 gap-5">
        {starts.map(({ id, title, color, description }) => (
          <button key={id} type="button" onClick={() => onStart(id)}
            className="surface group cursor-pointer overflow-hidden text-left transition-[box-shadow,border-color] hover:border-accent/40 hover:shadow-[var(--shadow-card-hover)]">
            <div className="grid-paper flex h-[clamp(110px,16vh,162px)] items-center justify-center border-b border-line"
              style={{ color, backgroundColor: `color-mix(in srgb, ${color} 8%, var(--color-panel))` }}>
              <Illustration mode={id} />
            </div>
            <div className="flex items-center justify-between gap-2 p-4 lg:px-5">
              <div>
                <span className="text-[15px] font-semibold">{title}</span>
                <p className="mt-1 text-[13px] text-fg-subtle">{description}</p>
              </div>
              <ChevronRightIcon className="size-4 text-fg-subtle transition-transform group-hover:translate-x-1 group-hover:text-accent" />
            </div>
          </button>
        ))}
      </div>
    </section>
  );
}
