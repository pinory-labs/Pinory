import type { PlatformRect } from "../../../resources/extension-runtime/platform-contract.ts";

export type HostKeyboardState = { visible: boolean; rect?: PlatformRect };
type ViewportSample = {
  width: number; height: number; layoutHeight: number; visualHeight: number; scale: number;
  orientation: string; touch: boolean; focused: boolean; nativeRect?: PlatformRect;
};

/** Keyboard presence belongs to the top window, independently of any App frame. */
export function createKeyboardTracker() {
  let baseline = 0, width = 0, orientation = "", visible = false;
  return {
    update(sample: ViewportSample): HostKeyboardState {
      const rotated = orientation !== sample.orientation || Math.abs(width - sample.width) > 80;
      if (rotated) { baseline = 0; visible = false; }
      orientation = sample.orientation; width = sample.width;
      if (sample.nativeRect) {
        visible = sample.nativeRect.height > 0 && sample.nativeRect.width > 0;
        return { visible, ...(visible ? { rect: sample.nativeRect } : {}) };
      }
      // Pinch zoom reduces visualViewport too, without opening a keyboard.
      if (!sample.touch || Math.abs(sample.scale - 1) > 0.05) { visible = false; return { visible }; }
      const layout = Math.max(sample.height, sample.layoutHeight);
      if (!baseline || !sample.focused) baseline = layout;
      const reduction = Math.max(layout - sample.visualHeight, sample.focused ? baseline - sample.visualHeight : 0);
      // Hysteresis keeps candidate-bar animation from toggling keyboard presence.
      // A keyboard can be dismissed while the input retains focus.
      visible = reduction > (visible ? 80 : 120);
      if (!visible) baseline = Math.max(baseline, layout);
      return { visible };
    }
  };
}

type VirtualKeyboard = EventTarget & { boundingRect: DOMRectReadOnly };
const listeners = new Set<(state: HostKeyboardState) => void>();
const frames = new Map<HTMLIFrameElement, boolean>();
let state: HostKeyboardState = { visible: false };
let stop: (() => void) | undefined;
let read: (() => HostKeyboardState) | undefined;

// ResizeObserver can run before visualViewport's notification. Read current
// top-level geometry when building a layout instead of reusing stale state.
export function readHostKeyboardState(): HostKeyboardState { return read?.() ?? state; }

/** One observer per window; all open Apps receive the same keyboard presence. */
export function observeHostKeyboard(frame: HTMLIFrameElement, listener: (state: HostKeyboardState) => void): () => void {
  listeners.add(listener);
  frames.set(frame, false);
  if (!stop) {
    const tracker = createKeyboardTracker();
    const viewport = window.visualViewport;
    const native = (navigator as Navigator & { virtualKeyboard?: VirtualKeyboard }).virtualKeyboard;
    read = () => {
      const rect = native?.boundingRect;
      const active = document.activeElement;
      return state = tracker.update({
        width: window.innerWidth, height: window.innerHeight, layoutHeight: document.documentElement.clientHeight,
        visualHeight: viewport?.height ?? window.innerHeight, scale: viewport?.scale ?? 1,
        orientation: String(window.screen.orientation?.angle ?? (window as Window & { orientation?: number }).orientation ?? 0),
        touch: navigator.maxTouchPoints > 0 || window.matchMedia("(pointer: coarse)").matches,
        focused: frames.get(active as HTMLIFrameElement) === true || active?.matches("input:not([readonly]):not([disabled]), textarea:not([readonly]):not([disabled]), [contenteditable]:not([contenteditable='false'])") === true,
        ...(rect ? { nativeRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height } } : {})
      });
    };
    const update = () => {
      readHostKeyboardState();
      for (const notify of listeners) notify(state);
    };
    let focusTimer: ReturnType<typeof setTimeout> | undefined;
    const focus = () => { clearTimeout(focusTimer); focusTimer = setTimeout(update, 0); };
    const inputFocus = (event: MessageEvent) => {
      if (event.data?.type !== "pinory:input-focus" || typeof event.data.focused !== "boolean") return;
      for (const [frame] of frames) if (event.source === frame.contentWindow) {
        frames.set(frame, event.data.focused); update(); break;
      }
    };
    const events: [EventTarget, string, EventListener][] = [
      [window, "resize", update], [window, "orientationchange", update], [window, "pageshow", update],
      [window, "focus", focus], [window, "blur", focus],
      [document, "focusin", focus], [document, "focusout", focus], [document, "visibilitychange", update],
      [window, "message", inputFocus as EventListener],
      ...(viewport ? [[viewport, "resize", update], [viewport, "scroll", update]] as [EventTarget, string, EventListener][] : []),
      ...(native ? [[native, "geometrychange", update]] as [EventTarget, string, EventListener][] : [])
    ];
    for (const [target, type, callback] of events) target.addEventListener(type, callback);
    stop = () => { clearTimeout(focusTimer); for (const [target, type, callback] of events) target.removeEventListener(type, callback); };
    update();
  } else listener(state);
  return () => { frames.delete(frame); listeners.delete(listener); if (!listeners.size) { stop?.(); stop = undefined; read = undefined; state = { visible: false }; } };
}
