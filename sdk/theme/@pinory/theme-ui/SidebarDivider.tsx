import { useRef } from "react";

const min = 25;
const max = 75;

export function SidebarDivider({ label, share, onResize }: { label: string; share: number; onResize: (share: number) => void }) {
  const drag = useRef<{ id: number; y: number; share: number; height: number }>(null);
  const resize = (next: number) => onResize(Math.round(Math.max(min, Math.min(max, next))));
  return <div className="workspace-sidebar-divider" role="separator" tabIndex={0} aria-orientation="horizontal"
    aria-label={label} aria-valuenow={share} aria-valuemin={min} aria-valuemax={max}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      const divider = event.currentTarget;
      const height = (divider.parentElement?.clientHeight ?? 0) - divider.offsetHeight;
      if (height <= 0) return;
      divider.setPointerCapture(event.pointerId);
      drag.current = { id: event.pointerId, y: event.clientY, share, height };
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start?.id === event.pointerId) resize(start.share + (event.clientY - start.y) / start.height * 100);
    }}
    onLostPointerCapture={() => { drag.current = null; }}
    onKeyDown={event => {
      const next = event.key === "ArrowUp" ? share - 5 : event.key === "ArrowDown" ? share + 5
        : event.key === "Home" ? min : event.key === "End" ? max : undefined;
      if (next === undefined) return;
      event.preventDefault();
      resize(next);
    }}/>;
}
