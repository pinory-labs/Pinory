import { useRef, type MouseEvent, type PointerEvent } from "react";

// A touch tap can arrive without a compatibility click after a gesture.
export function useTapButton() {
  const touch = useRef<{ button: HTMLButtonElement; id: number; x: number; y: number }>(null);
  const handled = useRef<HTMLButtonElement>(null);
  return (run: () => void) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      handled.current = null;
      touch.current = event.pointerType === "touch" && event.isPrimary
        ? { button: event.currentTarget, id: event.pointerId, x: event.clientX, y: event.clientY } : null;
    },
    onPointerCancel() { touch.current = null; },
    onPointerUp(event: PointerEvent<HTMLButtonElement>) {
      const start = touch.current;
      touch.current = null;
      if (!start || start.id !== event.pointerId || start.button !== event.currentTarget ||
          Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 6) return;
      const hit = event.currentTarget.ownerDocument.elementFromPoint(event.clientX, event.clientY);
      if (!hit || !event.currentTarget.contains(hit)) return;
      handled.current = event.currentTarget;
      event.currentTarget.focus({ preventScroll: true });
      run();
    },
    onClick(event: MouseEvent<HTMLButtonElement>) {
      if (event.detail === 0 || handled.current !== event.currentTarget) run();
      handled.current = null;
    },
  });
}
