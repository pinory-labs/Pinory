import assert from "node:assert/strict";
import test from "node:test";
import { captureConversationAnchor, conversationDistanceFromBottom, isConversationNearBottom, createConversationScroll } from "./conversation-scroll.ts";

test("scrolling up to the top activates a single history load per arrival", () => {
  let handle!: () => void, loads = 0;
  const viewport = { scrollTop: 300, clientHeight: 500, scrollHeight: 800,
    addEventListener: (name: string, listener: () => void) => { if (name === "scroll") handle = listener; }, removeEventListener() {} };
  const scroll = createConversationScroll(() => { loads++; });
  scroll.attach(viewport as unknown as HTMLElement, null);
  viewport.scrollTop = 0;
  handle(); handle();
  assert.equal(loads, 1);
  assert.equal(scroll.getSnapshot(), false);
  viewport.scrollTop = 250; handle();
  viewport.scrollTop = 0; handle();
  assert.equal(loads, 2);
  scroll.dispose();
});

test("upward wheel and touch intent can load history while the viewport is already at the top", () => {
  let loads = 0;
  const listeners = new Map<string, (event: any) => void>();
  const viewport = { scrollTop: 0, addEventListener(name: string, listener: (event: any) => void) { listeners.set(name, listener); },
    removeEventListener(name: string) { listeners.delete(name); } };
  const scroll = createConversationScroll(() => { loads++; });
  scroll.attach(viewport as unknown as HTMLElement, null);
  const wheel = (deltaY: number, deltaX = 0, ctrlKey = false) => listeners.get("wheel")!({ deltaY, deltaX, ctrlKey });
  wheel(10); wheel(-1, 10); wheel(-10, 0, true);
  assert.equal(loads, 0);
  wheel(-10);
  assert.equal(loads, 1);
  listeners.get("touchstart")!({ touches: [{ clientY: 100 }] });
  listeners.get("touchmove")!({ touches: [{ clientY: 90 }] });
  assert.equal(loads, 1);
  listeners.get("touchmove")!({ touches: [{ clientY: 110 }] });
  assert.equal(loads, 2);
  viewport.scrollTop = 30;
  wheel(-10);
  listeners.get("touchmove")!({ touches: [{ clientY: 120 }] });
  assert.equal(loads, 2);
  scroll.dispose();
  assert.equal(listeners.size, 0);
});

test("prepending history falls forward when projection removes the original anchor", () => {
  let scrollTop = 0, firstHeight = 80, secondTop = 140;
  const first = { dataset: { messageId: "merged-row" }, getBoundingClientRect: () => ({ top: 40 - scrollTop, bottom: 40 - scrollTop + firstHeight, height: firstHeight }) };
  const second = { dataset: { messageId: "next-row" }, getBoundingClientRect: () => ({ top: secondTop - scrollTop, bottom: secondTop - scrollTop + 80, height: 80 }) };
  const viewport = { clientHeight: 300, scrollHeight: 800,
    get scrollTop() { return scrollTop; }, set scrollTop(value: number) { scrollTop = value; },
    getBoundingClientRect: () => ({ top: 0 }),
    contains: () => true, querySelectorAll: () => [first, second],
  };
  const restore = captureConversationAnchor(viewport as unknown as HTMLElement);
  firstHeight = 0;
  secondTop += 200;
  viewport.scrollHeight += 200;
  restore();
  assert.equal(scrollTop, 200);
  assert.equal(second.getBoundingClientRect().top, 140, "the next visible row stays at its original viewport offset");
});

test("prepending history uses height delta when every visible row is reprojected", () => {
  let scrollTop = 0, scrollHeight = 800;
  const viewport = { clientHeight: 300,
    get scrollHeight() { return scrollHeight; }, get scrollTop() { return scrollTop; },
    set scrollTop(value: number) { scrollTop = value; },
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: () => [],
  };
  const restore = captureConversationAnchor(viewport as unknown as HTMLElement);
  const restoreRefresh = captureConversationAnchor(viewport as unknown as HTMLElement, "refresh");
  scrollHeight += 240;
  restoreRefresh();
  assert.equal(scrollTop, 0, "refresh growth may be below the reader and must not move them");
  restore();
  assert.equal(scrollTop, 240);
});

test("calculates distance from the conversation bottom", () => {
  assert.equal(conversationDistanceFromBottom({ scrollHeight: 1200, scrollTop: 700, clientHeight: 400 }), 100);
  assert.equal(conversationDistanceFromBottom({ scrollHeight: 900, scrollTop: 600, clientHeight: 400 }), 0);
});

test("uses a small bottom threshold to keep streaming attached", () => {
  assert.equal(isConversationNearBottom({ scrollHeight: 1200, scrollTop: 755, clientHeight: 400 }), true);
  assert.equal(isConversationNearBottom({ scrollHeight: 1200, scrollTop: 700, clientHeight: 400 }), false);
});

test("restoring an Agent's reading position cancels the previous view's pending bottom scroll", t => {
  const previous = (globalThis as any).window;
  const frames = new Map<number, FrameRequestCallback>(); let next = 0;
  (globalThis as any).window = { requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; }, cancelAnimationFrame: (id: number) => frames.delete(id) };
  t.after(() => { (globalThis as any).window = previous; });
  const viewport = { scrollTop: 240, scrollHeight: 2000, clientHeight: 500, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement;
  const scroll = createConversationScroll(); scroll.attach(viewport, null); scroll.pauseFollowing();
  const position = scroll.capturePosition(); scroll.settleToBottom();
  scroll.restorePosition(position);
  assert.equal(viewport.scrollTop, 240); assert.equal(scroll.getSnapshot(), false); assert.equal(frames.size, 0);
  scroll.restorePosition({ top: 0, following: true });
  assert.equal(viewport.scrollTop, 2000); assert.equal(scroll.getSnapshot(), true); scroll.dispose();
});

test("content resize follows before paint and leaves a reader's scroll position alone", t => {
  const previousWindow = (globalThis as any).window, previousObserver = globalThis.ResizeObserver;
  const frames = new Map<number, FrameRequestCallback>(); let next = 0;
  let resize!: () => void;
  (globalThis as any).window = { requestAnimationFrame: (callback: FrameRequestCallback) => { frames.set(++next, callback); return next; }, cancelAnimationFrame: (id: number) => frames.delete(id) };
  (globalThis as any).ResizeObserver = class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} };
  t.after(() => { (globalThis as any).window = previousWindow; globalThis.ResizeObserver = previousObserver; });
  const listeners = new Map<string, () => void>();
  let top = 500;
  const element = { scrollHeight: 1000, clientHeight: 500,
    get scrollTop() { return top; },
    set scrollTop(value: number) { top = Math.max(0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    addEventListener(name: string, listener: () => void) { listeners.set(name, listener); },
    removeEventListener(name: string) { listeners.delete(name); }
  };
  const viewport = element as unknown as HTMLElement;
  const scroll = createConversationScroll(); scroll.attach(viewport, {} as HTMLElement);
  element.scrollHeight = 1048; resize();
  assert.equal(viewport.scrollTop, 548, "follow the new bottom before paint, without waiting for another frame");
  assert.equal(frames.size, 0);
  // A real upward scroll pauses automatic following, including queued work.
  viewport.scrollTop = 200; listeners.get("scroll")!();
  assert.equal(scroll.getSnapshot(), false);
  element.scrollHeight = 1096; resize();
  assert.equal(viewport.scrollTop, 200);
  assert.equal(frames.size, 0);
  scroll.dispose();
});
