export const conversationBottomThreshold = 48;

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
export function createConversationScroll() {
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
    if (isConversationNearBottom(metricsFor(element))) {
      setFollowing(true);
    } else if (top < lastScrollTop - 1) {
      setFollowing(false);
      cancelSettling();
    }
    lastScrollTop = top;
  }

  function attach(element: HTMLElement | null, contentElement: HTMLElement | null) {
    viewport?.removeEventListener("scroll", handleScroll);
    viewport = element;
    element?.addEventListener("scroll", handleScroll, { passive: true });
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
    viewport?.removeEventListener("scroll", handleScroll);
    viewport = null;
    resizeObserver?.disconnect(); resizeObserver = null;
    if (followFrame !== null) window.cancelAnimationFrame(followFrame);
    followFrame = null;
    cancelSettling();
  }
  return { getSnapshot, subscribe, attach, dispose, pauseFollowing, requestFollow, settleToBottom, scrollToBottom, capturePosition, restorePosition };
}
