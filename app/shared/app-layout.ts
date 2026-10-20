import type { AppLayout, PlatformInsets, PlatformRect } from "../../resources/extension-runtime/platform-contract.ts";
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n));
function intersect(a: PlatformRect, b: PlatformRect): PlatformRect {
  const x = Math.min(a.x + a.width, Math.max(a.x, b.x)), y = Math.min(a.y + a.height, Math.max(a.y, b.y));
  return { x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x), height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y) };
}
export function measureAppLayout(input: { frame: PlatformRect; window: { width: number; height: number }; safeArea: PlatformInsets; capsule?: PlatformRect; visible?: PlatformRect; dpr?: number; mode: "safe" | "immersive" }): AppLayout {
  const f = input.frame, w = f.width, h = f.height;
  const safeArea = { top: clamp(input.safeArea.top - f.y, h), left: clamp(input.safeArea.left - f.x, w),
    right: clamp(f.x + w - (input.window.width - input.safeArea.right), w), bottom: clamp(f.y + h - (input.window.height - input.safeArea.bottom), h) };
  const local = (r: PlatformRect) => ({ ...r, x: r.x - f.x, y: r.y - f.y });
  const bounds = { x: 0, y: 0, width: w, height: h };
  const visibleRect = intersect(bounds, local(input.visible ?? { x: 0, y: 0, ...input.window }));
  let capsule = input.capsule ? intersect(bounds, local(input.capsule)) : null;
  if (capsule && (!capsule.width || !capsule.height)) capsule = null;
  const top = clamp(Math.max(safeArea.top, capsule ? capsule.y + capsule.height : 0, visibleRect.y), h);
  const left = clamp(Math.max(safeArea.left, visibleRect.x), w);
  const right = Math.min(w - safeArea.right, visibleRect.x + visibleRect.width);
  const bottom = Math.min(h - safeArea.bottom, visibleRect.y + visibleRect.height);
  const keyboardHeight = Math.max(0, h - visibleRect.y - visibleRect.height);
  return { width: w, height: h, devicePixelRatio: input.dpr ?? 1, orientation: w >= h ? "landscape" : "portrait", safeArea, capsule,
    usableRect: { x: left, y: top, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }, visibleRect,
    keyboard: { visible: keyboardHeight > 100, height: keyboardHeight > 100 ? keyboardHeight : 0 }, mode: input.mode };
}
