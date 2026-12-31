export function CropMarks({ className = "border-accent/50" }: { className?: string }) {
  const base = "pointer-events-none absolute h-3 w-3";
  return (
    <>
      <span className={`${base} left-3 top-3 border-l border-t ${className}`} />
      <span className={`${base} right-3 top-3 border-r border-t ${className}`} />
      <span className={`${base} bottom-3 left-3 border-b border-l ${className}`} />
      <span className={`${base} bottom-3 right-3 border-b border-r ${className}`} />
    </>
  );
}
