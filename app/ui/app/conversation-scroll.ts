export const conversationBottomThreshold = 48;

function isConversationAtTop(top: number) { return top <= 1; }

export function reachedConversationTop(top: number, previousTop: number) {
  return isConversationAtTop(top) && !isConversationAtTop(previousTop);
}

/** At the top, further upward gestures may not produce a scroll event. */
export function listenForConversationTopIntent(viewport: HTMLElement, onTop: () => void) {
  let lastTouchY: number | undefined;
  function wheel(event: WheelEvent) {
    if (!event.ctrlKey && event.deltaY < -Math.abs(event.deltaX) && isConversationAtTop(viewport.scrollTop)) onTop();
  }
  function touchStart(event: TouchEvent) {
    lastTouchY = event.touches.length === 1 ? event.touches[0]?.clientY : undefined;
  }
  function touchMove(event: TouchEvent) {
    const previousY = lastTouchY;
    touchStart(event);
    if (previousY !== undefined && lastTouchY !== undefined && lastTouchY > previousY && isConversationAtTop(viewport.scrollTop)) onTop();
  }
  viewport.addEventListener("wheel", wheel, { passive: true });
  viewport.addEventListener("touchstart", touchStart, { passive: true });
  viewport.addEventListener("touchmove", touchMove, { passive: true });
  return () => {
    viewport.removeEventListener("wheel", wheel);
    viewport.removeEventListener("touchstart", touchStart);
    viewport.removeEventListener("touchmove", touchMove);
  };
}

/** Keep a visible transcript row fixed even when projection merges that row away. */
export function captureConversationAnchor(viewport: HTMLElement, mode: "prepend" | "refresh" = "prepend"): () => void {
  const top = viewport.getBoundingClientRect().top;
  const bottom = top + viewport.clientHeight;
  const rows = viewport.querySelectorAll<HTMLElement>("[data-message-id]:not(.assistant-process-hidden-message)");
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]!.getBoundingClientRect().bottom <= top) low = middle + 1;
    else high = middle;
  }
  const anchors: Array<{ row: HTMLElement; offset: number }> = [];
  for (let index = low; index < rows.length; index += 1) {
    const row = rows[index]!;
    const rect = row.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > top) {
      anchors.push({ row, offset: rect.top - top });
      if (rect.top >= bottom) break;
    }
  }
  const initialScrollTop = viewport.scrollTop;
  const initialScrollHeight = viewport.scrollHeight;
  return () => {
    for (const anchor of anchors) {
      const row = viewport.contains(anchor.row) ? anchor.row
        : viewport.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(anchor.row.dataset.messageId!)}"]`);
      if (!row) continue;
      const rect = row.getBoundingClientRect();
      if (rect.height <= 0) continue;
      const delta = rect.top - viewport.getBoundingClientRect().top - anchor.offset;
      if (Math.abs(delta) > 1) viewport.scrollTop += delta;
      return;
    }
    if (mode !== "prepend") return;
    const heightDelta = viewport.scrollHeight - initialScrollHeight;
    if (Math.abs(heightDelta) > 1) viewport.scrollTop = initialScrollTop + heightDelta;
  };
}

export type ConversationScrollMetrics = {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
};

export function conversationDistanceFromBottom(metrics: ConversationScrollMetrics): number {
  return Math.max(metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight, 0);
}

export function isConversationNearBottom(
  metrics: ConversationScrollMetrics,
  threshold = conversationBottomThreshold
): boolean {
  return conversationDistanceFromBottom(metrics) <= threshold;
}

/** DOM and follow state are owned independently of the rendering framework. */
export function createConversationScroll(onTop?: () => void) {
  let following = true;
  let viewport: HTMLElement | null = null;
  const listeners = new Set<() => void>();
  const getSnapshot = () => following;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  function setFollowing(value: boolean) {
    if (following === value) return;
    following = value;
    for (const listener of listeners) listener();
  }
  let lastScrollTop = 0;
  let resizeObserver: ResizeObserver | null = null;
  let followFrame: number | null = null;
  let settleFrame: number | null = null;
  let removeTopIntent: (() => void) | undefined;

  function metricsFor(element: HTMLElement): ConversationScrollMetrics {
    return {
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      clientHeight: element.clientHeight
    };
  }

  function writeBottom(behavior: ScrollBehavior = "instant") {
    const element = viewport;
    if (!element) return;
    const top = element.scrollHeight;
    if (behavior === "smooth") {
      element.scrollTo({ top, behavior: "smooth" });
    } else {
      element.scrollTop = top;
    }
    lastScrollTop = element.scrollTop;
  }

  function requestFollow() {
    if (!following || followFrame !== null) return;
    followFrame = window.requestAnimationFrame(() => {
      followFrame = null;
      if (following) writeBottom("instant");
    });
  }

  function scrollToBottom(behavior: ScrollBehavior = "instant") {
    setFollowing(true);
    cancelSettling();
    if (followFrame !== null) window.cancelAnimationFrame(followFrame);
    followFrame = window.requestAnimationFrame(() => {
      followFrame = null;
      if (!following) return;
      writeBottom(behavior);
    });
  }

  function pauseFollowing() {
    setFollowing(false);
    cancelSettling();
  }

  function capturePosition() { return { top: viewport?.scrollTop ?? 0, following }; }

  function restorePosition(position: { top: number; following: boolean }) {
    cancelSettling();
    if (followFrame !== null) window.cancelAnimationFrame(followFrame);
    followFrame = null;
    setFollowing(position.following);
    if (position.following) writeBottom();
    else if (viewport) { viewport.scrollTop = position.top; lastScrollTop = viewport.scrollTop; }
  }

  function cancelSettling() {
    if (settleFrame === null) return;
    window.cancelAnimationFrame(settleFrame);
    settleFrame = null;
  }

  function settleToBottom(maxFrames = 15, requiredStableFrames = 2) {
    cancelSettling();
    setFollowing(true);
    let frame = 0;
    let stableFrames = 0;
    let previousHeight = -1;

    const settle = () => {
      settleFrame = null;
      const element = viewport;
      if (!element || !following) return;
      writeBottom("instant");
      const height = element.scrollHeight;
      stableFrames = height === previousHeight ? stableFrames + 1 : 0;
      previousHeight = height;
      frame += 1;
      if (stableFrames >= requiredStableFrames || frame >= maxFrames) return;
      settleFrame = window.requestAnimationFrame(settle);
    };

    settleFrame = window.requestAnimationFrame(settle);
  }

  function handleScroll() {
    const element = viewport;
    if (!element) return;
    const top = element.scrollTop;
    const reachedTop = reachedConversationTop(top, lastScrollTop);
    if (isConversationNearBottom(metricsFor(element)) && !(reachedTop && onTop)) {
      setFollowing(true);
    } else if (top < lastScrollTop - 1) {
      setFollowing(false);
      cancelSettling();
    }
    lastScrollTop = top;
    if (reachedTop) onTop?.();
  }

  function attach(element: HTMLElement | null, contentElement: HTMLElement | null) {
    viewport?.removeEventListener("scroll", handleScroll);
    removeTopIntent?.();
    viewport = element;
    element?.addEventListener("scroll", handleScroll, { passive: true });
    removeTopIntent = element && onTop ? listenForConversationTopIntent(element, onTop) : undefined;
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (!element) return;
    lastScrollTop = element.scrollTop;
    if (typeof ResizeObserver === "undefined") return;
    resizeObserver = new ResizeObserver(() => {
      // ResizeObserver runs after layout and before paint. Scroll in this phase:
      // deferring to rAF exposes one frame with the old position for every line.
      // This changes only the scroll offset, not the observed boxes' dimensions.
      if (following) writeBottom();
    });
    resizeObserver.observe(element);
    if (contentElement) resizeObserver.observe(contentElement, { box: "border-box" });
  }

  function dispose() {
    attach(null, null);
    if (followFrame !== null) window.cancelAnimationFrame(followFrame);
    followFrame = null;
    cancelSettling();
  }
  return { getSnapshot, subscribe, attach, dispose, pauseFollowing, requestFollow, settleToBottom, scrollToBottom, capturePosition, restorePosition };
}
