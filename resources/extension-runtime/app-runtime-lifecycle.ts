export type AppRuntimePauseReason = "inactive" | "covered" | "background";
export type AppRuntimeLifecycleContext = {
  active?: boolean;
  obscured?: boolean;
  visible?: boolean;
  browserFullscreen?: boolean;
  viewport?: {
    width?: number;
    height?: number;
    devicePixelRatio?: number;
    orientation?: "portrait" | "landscape";
    safeArea?: { top?: number; right?: number; bottom?: number; left?: number };
  };
};
export type AppRuntimeLifecycleEvent =
  | { type: "ready"; context: AppRuntimeLifecycleContext }
  | { type: "pause"; reason: AppRuntimePauseReason }
  | { type: "resume"; context: AppRuntimeLifecycleContext }
  | { type: "visibilitychange"; visible: boolean }
  | { type: "resize"; viewport: NonNullable<AppRuntimeLifecycleContext["viewport"]> }
  | { type: "orientationchange"; orientation: "portrait" | "landscape" }
  | { type: "fullscreenchange"; active: boolean }
  | { type: "closeRequested"; reason?: "user" | "app" | "teardown" }
  | { type: "closed" }
  | { type: "error"; error: string };

type LifecycleEventType = AppRuntimeLifecycleEvent["type"];
type EventFor<T extends LifecycleEventType> = Extract<AppRuntimeLifecycleEvent, { type: T }>;
type LifecycleListener<T extends LifecycleEventType = LifecycleEventType> = (event: EventFor<T>) => void | Promise<void>;

function pauseReason(context: AppRuntimeLifecycleContext): AppRuntimePauseReason | undefined {
  if (context.visible === false) return "background";
  if (context.active === false) return "inactive";
  if (context.obscured === true) return "covered";
  return undefined;
}

export function createAppRuntimeLifecycle() {
  const listeners = new Map<LifecycleEventType, Set<(event: AppRuntimeLifecycleEvent) => void | Promise<void>>>();
  let context: AppRuntimeLifecycleContext | undefined;
  let paused = false;
  let currentPauseReason: AppRuntimePauseReason | undefined;
  let readySent = false;
  let closed = false;

  function dispatch(event: AppRuntimeLifecycleEvent): Promise<void> {
    const pending: Promise<void>[] = [];
    for (const listener of [...(listeners.get(event.type) ?? [])]) {
      try {
        const result = listener(event);
        if (result && typeof (result as Promise<void>).then === "function") {
          pending.push(Promise.resolve(result).catch(error => { console.error("App runtime lifecycle listener failed", error); }));
        }
      } catch (error) { console.error("App runtime lifecycle listener failed", error); }
    }
    return Promise.all(pending).then(() => {});
  }

  function on<T extends LifecycleEventType>(type: T, listener: LifecycleListener<T>): () => void {
    if (closed) return () => {};
    const group = listeners.get(type) ?? new Set<(event: AppRuntimeLifecycleEvent) => void | Promise<void>>();
    group.add(listener as (event: AppRuntimeLifecycleEvent) => void | Promise<void>);
    listeners.set(type, group);
    return () => { group.delete(listener as (event: AppRuntimeLifecycleEvent) => void | Promise<void>); if (!group.size) listeners.delete(type); };
  }

  function update(next: AppRuntimeLifecycleContext) {
    if (closed) return;
    const previous = context;
    context = next;
    if (!previous || !readySent) return;
    const wasVisible = previous.visible !== false, isVisible = next.visible !== false;
    if (wasVisible !== isVisible) dispatch({ type: "visibilitychange", visible: isVisible });
    if (JSON.stringify(previous.viewport) !== JSON.stringify(next.viewport) && next.viewport) {
      dispatch({ type: "resize", viewport: next.viewport });
    }
    if (previous.viewport?.orientation !== next.viewport?.orientation && next.viewport?.orientation) {
      dispatch({ type: "orientationchange", orientation: next.viewport.orientation });
    }
    if (Boolean(previous.browserFullscreen) !== Boolean(next.browserFullscreen)) {
      dispatch({ type: "fullscreenchange", active: Boolean(next.browserFullscreen) });
    }
    const shouldPause = pauseReason(next);
    if (shouldPause && shouldPause !== currentPauseReason) {
      paused = true;
      currentPauseReason = shouldPause;
      dispatch({ type: "pause", reason: shouldPause });
    } else if (!shouldPause && paused) {
      paused = false;
      currentPauseReason = undefined;
      dispatch({ type: "resume", context: next });
    }
  }

  function ready(initial: AppRuntimeLifecycleContext) {
    if (closed || readySent) return;
    readySent = true;
    context = initial;
    dispatch({ type: "ready", context: initial });
    const reason = pauseReason(initial);
    if (reason) { paused = true; currentPauseReason = reason; dispatch({ type: "pause", reason }); }
  }

  async function hostEvent(event: Extract<AppRuntimeLifecycleEvent, { type: "closeRequested" | "error" }>) {
    if (!closed) await dispatch(event);
  }

  function fail(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    hostEvent({ type: "error", error: message });
  }

  async function finish() {
    if (closed) return;
    await dispatch({ type: "closed" });
    closed = true;
    listeners.clear();
  }

  return { on, ready, update, hostEvent, fail, finish };
}
