import { computed, nextTick, onBeforeUnmount, ref, watch, type Ref } from "vue";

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

export function useConversationScroll(
  viewport: Ref<HTMLElement | null>,
  content: Ref<HTMLElement | null>
) {
  const isFollowing = ref(true);
  const showJumpToBottom = computed(() => !isFollowing.value);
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
    const element = viewport.value;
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
    if (!isFollowing.value || followFrame !== null) return;
    followFrame = window.requestAnimationFrame(() => {
      followFrame = null;
      if (isFollowing.value) writeBottom("instant");
    });
  }

  function scrollToBottom(behavior: ScrollBehavior = "instant") {
    isFollowing.value = true;
    cancelSettling();
    void nextTick(() => {
      if (followFrame !== null) {
        window.cancelAnimationFrame(followFrame);
        followFrame = null;
      }
      writeBottom(behavior);
    });
  }

  function pauseFollowing() {
    isFollowing.value = false;
    cancelSettling();
  }

  function cancelSettling() {
    if (settleFrame === null) return;
    window.cancelAnimationFrame(settleFrame);
    settleFrame = null;
  }

  function settleToBottom(maxFrames = 15, requiredStableFrames = 2) {
    cancelSettling();
    isFollowing.value = true;
    let frame = 0;
    let stableFrames = 0;
    let previousHeight = -1;

    const settle = () => {
      settleFrame = null;
      const element = viewport.value;
      if (!element || !isFollowing.value) return;
      writeBottom("instant");
      const height = element.scrollHeight;
      stableFrames = height === previousHeight ? stableFrames + 1 : 0;
      previousHeight = height;
      frame += 1;
      if (stableFrames >= requiredStableFrames || frame >= maxFrames) return;
      settleFrame = window.requestAnimationFrame(settle);
    };

    void nextTick(() => {
      if (isFollowing.value && settleFrame === null) settleFrame = window.requestAnimationFrame(settle);
    });
  }

  function handleScroll() {
    const element = viewport.value;
    if (!element) return;
    const top = element.scrollTop;
    if (isConversationNearBottom(metricsFor(element))) {
      isFollowing.value = true;
    } else if (top < lastScrollTop - 1) {
      isFollowing.value = false;
      cancelSettling();
    }
    lastScrollTop = top;
  }

  function connect(element: HTMLElement | null, contentElement: HTMLElement | null) {
    resizeObserver?.disconnect();
    resizeObserver = null;
    if (!element) return;
    lastScrollTop = element.scrollTop;
    if (typeof ResizeObserver === "undefined") return;
    resizeObserver = new ResizeObserver(requestFollow);
    resizeObserver.observe(element);
    if (contentElement) resizeObserver.observe(contentElement);
  }

  watch([viewport, content], ([element, contentElement], _, onCleanup) => {
    element?.addEventListener("scroll", handleScroll, { passive: true });
    connect(element, contentElement);
    onCleanup(() => element?.removeEventListener("scroll", handleScroll));
  }, { flush: "post", immediate: true });

  onBeforeUnmount(() => {
    resizeObserver?.disconnect();
    if (followFrame !== null) window.cancelAnimationFrame(followFrame);
    cancelSettling();
  });

  return {
    isFollowing,
    pauseFollowing,
    requestFollow,
    settleToBottom,
    scrollToBottom,
    showJumpToBottom
  };
}
