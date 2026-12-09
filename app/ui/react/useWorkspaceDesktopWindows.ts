import { useCallback, useLayoutEffect, useState } from "react";

export type WindowRect = { x: number; y: number; width: number; height: number };
type Frame = { rect?: WindowRect; maximized?: boolean; minimized?: boolean };
type DesktopState = {
  scope: string;
  frames: Readonly<Record<string, Frame>>;
  order: readonly string[];
};

const initial = (scope: string): DesktopState => ({ scope, frames: {}, order: [] });
const raise = (order: readonly string[], id: string) => order.at(-1) === id ? order : [...order.filter(value => value !== id), id];

/** Tracks window presentation. The workspace, not the manager, owns open views. */
export function useWorkspaceDesktopWindows(scope: string, registered: readonly string[], open: readonly string[]) {
  const [stored, set] = useState(() => initial(scope));
  const state = stored.scope === scope ? stored : initial(scope);
  const update = useCallback((action: (current: DesktopState) => DesktopState) =>
    set(value => action(value.scope === scope ? value : initial(scope))), [scope]);
  const raiseWindow = useCallback((id: string) => update(current => {
    const order = raise(current.order, id);
    const frame = current.frames[id];
    if (order === current.order && !frame?.minimized) return current;
    return { ...current, order, frames: frame?.minimized
      ? { ...current.frames, [id]: { ...frame, minimized: false } } : current.frames };
  }), [update]);
  useLayoutEffect(() => {
    const live = new Set(registered);
    update(current => {
      const order = current.order.filter(id => live.has(id));
      const frames = Object.entries(current.frames).filter(([id]) => live.has(id));
      return order.length === current.order.length && frames.length === Object.keys(current.frames).length
        ? current : { ...current, order, frames: Object.fromEntries(frames) };
    });
  }, [registered, update]);
  const live = new Set(open);
  // Utility surfaces share the z-order without taking the foreground window slot.
  const layers = [...registered.filter(id => !state.order.includes(id)), ...state.order];
  const stack = [...[...live].filter(id => !state.order.includes(id)), ...state.order.filter(id => live.has(id))]
    .filter(id => !state.frames[id]?.minimized);
  const change = (id: string, changeFrame: (frame: Frame) => Frame) => update(current => ({
    ...current, frames: { ...current.frames, [id]: changeFrame(current.frames[id] ?? {}) },
  }));
  return {
    raise: raiseWindow,
    frontMaximized: Boolean(state.frames[stack.at(-1) ?? ""]?.maximized),
    frame(id: string) {
      const value = state.frames[id];
      return {
        rect: value?.rect,
        maximized: Boolean(value?.maximized),
        minimized: Boolean(value?.minimized),
        front: stack.at(-1) === id,
        layer: layers.indexOf(id) * 2 + 1,
        minimize: () => change(id, frame => ({ ...frame, minimized: true })),
        maximize: () => change(id, frame => ({ ...frame, maximized: !frame.maximized })),
        layout: (rect: WindowRect) => change(id, frame => ({ ...frame, rect })),
      };
    },
  };
}
export type WorkspaceDesktopWindows = ReturnType<typeof useWorkspaceDesktopWindows>;
