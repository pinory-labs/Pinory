import type { AppLayout } from "./platform-contract.ts";
/** Apply host measurements once; do not add env(safe-area-inset-*) again.
 * usableRect already accounts for clipping. Do not subtract keyboard.height
 * from it, or subtract keyboard height from an already resized iframe. */
export function applyAppLayout(layout: AppLayout, element: HTMLElement = document.documentElement) {
  const values = {
    width: layout.width, height: layout.height,
    "safe-top": layout.safeArea.top, "safe-right": layout.safeArea.right,
    "safe-bottom": layout.safeArea.bottom, "safe-left": layout.safeArea.left,
    "usable-x": layout.usableRect.x, "usable-y": layout.usableRect.y,
    "usable-width": layout.usableRect.width, "usable-height": layout.usableRect.height,
    "usable-right": Math.max(0, layout.width - layout.usableRect.x - layout.usableRect.width),
    "usable-bottom": Math.max(0, layout.height - layout.usableRect.y - layout.usableRect.height),
    "keyboard-height": layout.keyboard.height,
  };
  for (const [key, value] of Object.entries(values)) element.style.setProperty(`--pinory-${key}`, `${value}px`);
}
