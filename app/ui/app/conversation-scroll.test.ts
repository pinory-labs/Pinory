import assert from "node:assert/strict";
import test from "node:test";
import { conversationDistanceFromBottom, isConversationNearBottom, createConversationScroll } from "./conversation-scroll.ts";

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
