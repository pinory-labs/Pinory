/** Layout writes run after ResizeObserver delivery, once per animation frame. */
export function observeLayout(elements: readonly Element[], update: () => void): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  let active = true;
  let frame: number | null = null;
  const observer = new ResizeObserver(() => {
    if (!active || frame !== null) return;
    frame = window.requestAnimationFrame(() => {
      frame = null;
      if (active) update();
    });
  });
  for (const element of elements) observer.observe(element);
  return () => {
    active = false;
    observer.disconnect();
    if (frame !== null) window.cancelAnimationFrame(frame);
    frame = null;
  };
}
