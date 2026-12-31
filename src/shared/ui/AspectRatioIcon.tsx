/** 画幅预览图标：按比例绘制的小矩形，用于画幅选择器与设置页。 */
export function AspectRatioIcon({
  width,
  height,
  active,
}: {
  width: number;
  height: number;
  active?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      className={`block rounded-[3px] border ${active ? "border-accent bg-accent/25" : "border-current"}`}
      style={{ width, height }}
    />
  );
}
