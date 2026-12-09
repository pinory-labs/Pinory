import { useUiText } from "../app/interface-messages";
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { WorkspaceViewScene } from "../../../resources/extension-runtime/workspace-theme-views";
import type { ThemePrograms, ThemeProgramValue } from "../../../resources/extension-runtime/workspace-theme-program";
import { observeThemeRegions, type ViewRect } from "./workspace-view-geometry";
import { ThemeProgramContext } from "./workspace-theme-program-client";
import type { ThemeViewState } from "./useWorkspaceThemeData";

type Point = [number, number];
type Scene = { size: Point; points: Point[] };
type Gesture = {
  index: number; item: HTMLElement; origin: Point; target: Point; start?: Point; scroll?: Point;
  pointer?: number; moved: boolean; finishing?: boolean; revision: number; inFlight: boolean;
};
const arrows = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] } as const;
const same = (a: Point, b: Point) => a[0] === b[0] && a[1] === b[1];
const dataKey = (state: ThemeViewState | null, key: string | undefined) =>
  state && key && Object.hasOwn(state.data, key) ? state.data[key] : undefined;
const point = (value: ThemeProgramValue): Point | undefined =>
  Array.isArray(value) && value.length === 2 && value.every(n => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 500_000)
    ? value as Point : undefined;
const fits = (p: Point, size: Point, width: number, height: number) =>
  p[0] + width <= size[0] && p[1] + height <= size[1];
function parseScene(value: ThemeProgramValue, count: number, width: number, height: number): Scene | undefined {
  if (!Array.isArray(value) || value.length !== 2 || !Array.isArray(value[1]) || value[1].length !== count) return;
  const size = point(value[0]!);
  if (!size || size[0] < 1 || size[1] < 1) return;
  const points = value[1].map(point);
  if (points.every(p => p && fits(p, size, width, height))) return { size, points: points as Point[] };
}

/** A positioned repeat container. The package plans every position and edit. */
export function WorkspaceThemeScene({ config, programs, keys, render, empty, label, state, style, look, instructions }: {
  config: WorkspaceViewScene; programs: ThemePrograms; keys: string[]; render: (index: number) => ReactNode; empty?: ReactNode;
  label: string; state: ThemeViewState | null; style?: CSSProperties; look?: string; instructions?: string;
}) {
  const text = useUiText();
  const client = useContext(ThemeProgramContext);
  const viewport = useRef<HTMLDivElement>(null);
  const edit = useRef<Gesture | null>(null);
  const suppressClick = useRef(false);
  const instructionId = useId();
  const [scene, setScene] = useState<Scene>();
  const [size, setSize] = useState<Point>([1, 1]);
  const [regions, setRegions] = useState<readonly ViewRect[]>([]);
  const [message, announce] = useState("");
  const { width, height, gap, arrange, edit: configEdit } = config;
  const saved = dataKey(state, configEdit?.data);
  const keySignature = JSON.stringify(keys);

  useLayoutEffect(() => {
    const node = viewport.current!;
    const resize = () => {
      const next: Point = [node.clientWidth, node.clientHeight];
      setSize(old => same(old, next) ? old : next);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(node); resize();
    const unobserve = observeThemeRegions(node, measured => setRegions(old => old.length === measured.length &&
      old.every((r, i) => r.x === measured[i]!.x && r.y === measured[i]!.y &&
        r.width === measured[i]!.width && r.height === measured[i]!.height) ? old : measured));
    return () => { observer.disconnect(); unobserve?.(); };
  }, []);

  const clear = (gesture: Gesture) => {
    gesture.item.style.removeProperty("translate");
    delete gesture.item.dataset.moving;
  };
  function cancel() {
    if (edit.current) clear(edit.current);
    edit.current = null;
  }
  function rectangles(x = 0, y = 0) {
    return regions.map(r => [Math.floor(r.x + x), Math.floor(r.y + y), Math.ceil(r.width), Math.ceil(r.height)]);
  }
  useEffect(() => {
    let live = true;
    cancel();
    // Layout is independent of labels and tool callbacks. Never send those to rules.
    const frame = requestAnimationFrame(() => {
      if (!client || !keys.length || size.some(n => n <= 1)) { setScene(undefined); return; }
      void client.run(programs, arrange, [size, [width, height, gap], rectangles(), keys, saved ?? null])
        .then(result => {
          if (!live) return;
          const next = parseScene(result, keys.length, width, height);
          if (next) setScene(next);
          else client.fault();
        }, () => { if (live) setScene(undefined); });
    });
    return () => { live = false; cancelAnimationFrame(frame); cancel(); };
  }, [client, programs, arrange, keySignature, size, width, height, gap, saved, regions]);

  function target(event: { target: EventTarget | null }): Gesture | undefined {
    if (!(event.target instanceof Element)) return;
    const item = event.target.closest<HTMLElement>("[data-scene-index]");
    if (!item || !viewport.current?.contains(item)) return;
    const index = Number(item.dataset.sceneIndex);
    const origin = scene?.points[index];
    if (origin) return { index, item, origin, target: origin, moved: false, revision: 0, inFlight: false };
  }

  async function resolve(gesture: Gesture) {
    if (!client || !configEdit || !scene) return;
    const rects = rectangles(viewport.current?.scrollLeft, viewport.current?.scrollTop);
    const result = await client.run(programs, configEdit.move,
      [gesture.target, gesture.origin, scene.size, [width, height, gap], rects,
        scene.points.filter((_, index) => index !== gesture.index)]);
    if (result === null) return gesture.origin;
    const position = point(result);
    if (!position || !fits(position, scene.size, width, height)) { client.fault(); return; }
    return position;
  }

  function preview(gesture: Gesture, position: Point) {
    gesture.moved = true;
    gesture.target = position;
    gesture.revision++;
    if (gesture.inFlight) return;
    gesture.inFlight = true;
    const revision = gesture.revision;
    void resolve(gesture).then(next => {
      if (edit.current === gesture && next && revision === gesture.revision) {
        gesture.item.dataset.moving = "true";
        gesture.item.style.translate = `${next[0] - gesture.origin[0]}px ${next[1] - gesture.origin[1]}px`;
      }
    }, () => undefined).finally(() => {
      gesture.inFlight = false;
      if (edit.current === gesture && revision !== gesture.revision) preview(gesture, gesture.target);
    });
  }

  async function finish(commit: boolean) {
    const gesture = edit.current;
    if (!gesture) return;
    if (gesture.finishing) return;
    if (!commit || !gesture.moved || !configEdit || !client) { cancel(); return; }
    gesture.finishing = true;
    try {
      const final = await resolve(gesture);
      if (edit.current !== gesture) return;
      if (final && !same(final, gesture.origin)) {
        const key = keys[gesture.index];
        if (key !== undefined) {
          // Optimistic per-key update; reruns against a new revision on conflict.
          state?.update(configEdit.data, previous => client.reduce(programs, configEdit.commit, [previous ?? null, key, final], previous));
          setScene(current => {
            if (!current || current !== scene) return current;
            const points = current.points.slice(); points[gesture.index] = final;
            return { ...current, points };
          });
          announce(text("themePositionSaved"));
        }
      }
    } catch {
      // The scoped worker reports faults through the workspace recovery path.
    } finally { if (edit.current === gesture) cancel(); }
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    suppressClick.current = false;
    if (!configEdit || !state?.ready || !scene || !event.nativeEvent.isTrusted || !event.isPrimary || event.button !== 0) return;
    const gesture = target(event), node = viewport.current;
    if (!gesture || !node) return;
    cancel();
    edit.current = { ...gesture, pointer: event.pointerId, start: [event.clientX, event.clientY], scroll: [node.scrollLeft, node.scrollTop] };
  }
  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    const gesture = edit.current, node = viewport.current;
    if (!gesture || gesture.pointer !== event.pointerId || !gesture.start || !gesture.scroll || !node) return;
    const x = event.clientX - gesture.start[0], y = event.clientY - gesture.start[1];
    if (!gesture.moved) {
      if (Math.hypot(x, y) < 6) return;
      node.setPointerCapture(event.pointerId);
    }
    const { left, right, top, bottom } = node.getBoundingClientRect();
    const edge = (position: number, low: number, high: number) => position > high - 24 ? 16 : position < low + 24 ? -16 : 0;
    node.scrollBy(edge(event.clientX, left, right), edge(event.clientY, top, bottom));
    preview(gesture, [gesture.origin[0] + x + node.scrollLeft - gesture.scroll[0], gesture.origin[1] + y + node.scrollTop - gesture.scroll[1]]);
  }
  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const gesture = edit.current;
    if (!gesture || gesture.pointer !== event.pointerId) return;
    if (commit && !event.nativeEvent.isTrusted) return;
    // The browser releases pointer capture after pointerup. That must not
    // cancel an already submitted drop while its Worker reply is in flight.
    gesture.pointer = undefined;
    suppressClick.current = gesture.moved && commit;
    void finish(commit);
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (!configEdit || !state?.ready || !scene || !event.nativeEvent.isTrusted ||
      edit.current?.pointer !== undefined || edit.current?.finishing) return;
    const next = target(event), old = edit.current;
    if (!next) return;
    if (old?.index === next.index && (event.key === "Enter" || event.key === "Escape")) {
      event.preventDefault(); event.stopPropagation();
      void finish(event.key === "Enter");
      return;
    }
    const direction = Object.hasOwn(arrows, event.key) ? arrows[event.key as keyof typeof arrows] : undefined;
    if (!direction || (!old && !event.altKey)) return;
    event.preventDefault(); event.stopPropagation();
    const gesture = old?.index === next.index ? old : next;
    if (!old) announce(text("themePositionKeyboard"));
    edit.current = gesture;
    const step = configEdit.step * (event.shiftKey ? 4 : 1);
    preview(gesture, [gesture.target[0] + step * direction[0], gesture.target[1] + step * direction[1]]);
    gesture.item.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  const visible = scene?.points.length === keys.length ? scene : undefined;
  return <div ref={viewport} className="workspace-view-placement" data-free-layout data-look={look}
    data-placement-ready={Boolean(visible && (!configEdit || state?.ready)) || undefined}
    role="group" aria-label={label} aria-describedby={configEdit && instructionId}
    style={{ ...style, width: "100%", display: "block", overflow: "auto" }}
    onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={event => end(event, true)}
    onPointerCancel={event => end(event, false)} onLostPointerCapture={event => end(event, false)}
    onPointerLeave={() => { if (!edit.current?.moved && edit.current?.pointer !== undefined) cancel(); }}
    onBlur={event => { if (edit.current?.pointer === undefined && !edit.current?.finishing && !edit.current?.item.contains(event.relatedTarget)) cancel(); }}
    onClickCapture={event => {
      if (suppressClick.current && event.detail) { event.preventDefault(); event.stopPropagation(); }
      suppressClick.current = false;
    }} onKeyDownCapture={keyboard}>
    {configEdit && <span className="sr-only" id={instructionId}>{instructions}</span>}
    <span className="workspace-view-state-status" role="status" data-error={Boolean(state?.error) || undefined}>{state?.error ?? message}</span>
    {visible && keys.length ? <div className="workspace-view-placement-canvas" style={{ width: visible.size[0], height: visible.size[1] }}>
      {keys.map((key, index) => {
        const [x, y] = visible.points[index]!;
        return <div key={key} className="workspace-view-placement-item" data-position-key={key} data-scene-index={index}
          style={{ left: x, top: y, width, height }}>{render(index)}</div>;
      })}
    </div> : !keys.length ? empty : null}
  </div>;
}
