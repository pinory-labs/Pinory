import test from "node:test";
import assert from "node:assert/strict";

const interactions = await import(`../lib/interactions.mjs?action-unit=${Date.now()}`);

function harness() {
  const commands = [];
  const actions = [];
  const runtime = {
    interactionMode: "direct",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map([
      [1, { selector: "#source", tag: "button", type: "", text: "Source" }],
      [2, { selector: "#target", tag: "button", type: "", text: "Target" }]
    ]),
    connection: {
      async send(method, params = {}) {
        commands.push({ method, params });
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression.includes("return {left:rect.left")) {
          const target = expression.includes("#target");
          return { result: { value: { left: target ? 300 : 50, top: 50, right: target ? 380 : 130, bottom: 90, width: 80, height: 40, viewportWidth: 800, viewportHeight: 600, visible: true } } };
        }
        if (expression.includes("receivesEvents")) {
          const target = expression.includes("#target");
          return { result: { value: { attached: true, visible: true, receivesEvents: true, disabled: false, editable: true, rect: { x: target ? 300 : 50, y: 50, width: 80, height: 40 } } } };
        }
        if (expression.includes("viewportWidth: innerWidth")) {
          const target = expression.includes("#target");
          return { result: { value: { x: target ? 300 : 50, y: 50, width: 80, height: 40, viewportWidth: 800, viewportHeight: 600, disabled: false } } };
        }
        if (expression.includes("const timeoutMs")) return { result: { value: { settled: true, elapsed: 1, readyState: "complete" } } };
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    async ensureInteraction() { return runtime; },
    get() { return runtime; },
    record(_session, action) { actions.push(action); }
  };
  return { manager, runtime, commands, actions };
}

test("key chords emit explicit modifier lifecycle and a trace action", async () => {
  const { manager, commands, actions } = harness();
  await interactions.pressKey(manager, { session: "test", key: "Ctrl+A" });
  const events = commands.filter((entry) => entry.method === "Input.dispatchKeyEvent").map((entry) => entry.params);
  assert.deepEqual(events.map((event) => [event.type, event.key, event.modifiers]), [
    ["rawKeyDown", "Control", 2],
    ["rawKeyDown", "A", 2],
    ["keyUp", "A", 2],
    ["keyUp", "Control", 0]
  ]);
  assert.equal(actions[0].type, "pressKey");
  assert.equal(actions[0].key, "Control+A");
});

test("humanized click and typing expose bounded input-event receipts", async () => {
  const clickHarness = harness();
  clickHarness.runtime.interactionMode = "humanized";
  const clicked = await interactions.click(clickHarness.manager, { session: "test", ref: 1 });
  assert.ok(clicked.pointerMoves >= 14);
  assert.equal(clickHarness.commands.filter((entry) => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mouseMoved").length, clicked.pointerMoves);

  const typeHarness = harness();
  typeHarness.runtime.interactionMode = "humanized";
  const typed = await interactions.typeText(typeHarness.manager, { session: "test", ref: 1, text: "42", typingStyle: "precise" });
  assert.ok(typed.pointerMoves >= 14);
  assert.equal(typed.keyEvents, 10);
  assert.equal(typeHarness.commands.filter((entry) => entry.method === "Input.dispatchKeyEvent").length, typed.keyEvents);
});

test("pointer actions use native button and clickCount envelopes", async () => {
  const doubleHarness = harness();
  await interactions.doubleClick(doubleHarness.manager, { session: "test", ref: 1 });
  const doubleEvents = doubleHarness.commands.filter((entry) => entry.method === "Input.dispatchMouseEvent").map((entry) => entry.params);
  assert.deepEqual(doubleEvents.filter((event) => event.type === "mousePressed").map((event) => event.clickCount), [1, 2]);
  assert.equal(doubleHarness.actions[0].type, "doubleClick");

  const rightHarness = harness();
  await interactions.rightClick(rightHarness.manager, { session: "test", ref: 1 });
  const rightPress = rightHarness.commands.find((entry) => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mousePressed");
  assert.equal(rightPress.params.button, "right");
  assert.equal(rightHarness.actions[0].type, "rightClick");
});

test("scroll into view falls back once when a native wheel command times out", async () => {
  let fallbackUsed = false;
  let wheelAttempts = 0;
  const actions = [];
  const runtime = {
    interactionMode: "humanized",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map([[3, { selector: "#offscreen", tag: "button", type: "", text: "Offscreen" }]]),
    connection: {
      async send(method, params = {}) {
        if (method === "Page.bringToFront") return {};
        if (method === "Input.dispatchMouseEvent" && params.type === "mouseWheel") {
          wheelAttempts += 1;
          throw new Error("CDP command timed out: Input.dispatchMouseEvent (mouseWheel)");
        }
        if (method !== "Runtime.evaluate") return {};
        if (params.expression.includes("scrollIntoView({block:'center'")) {
          fallbackUsed = true;
          return { result: { value: true } };
        }
        if (params.expression.includes("return {left:rect.left")) return {
          result: { value: { left: 20, top: fallbackUsed ? 20 : 1000, right: 100, bottom: fallbackUsed ? 60 : 1040, width: 80, height: 40, viewportWidth: 800, viewportHeight: 600, visible: fallbackUsed } }
        };
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    async ensureInteraction() { return runtime; },
    get() { return runtime; },
    record(_session, action) { actions.push(action); }
  };
  const result = await interactions.scrollIntoView(manager, { session: "test", ref: 3 });
  assert.equal(wheelAttempts, 1);
  assert.equal(result.fallback, true);
  assert.equal(actions[0].type, "scrollIntoView");
});

test("hover and drag preserve pointer-only human interaction envelopes", async () => {
  const hoverHarness = harness();
  await interactions.hover(hoverHarness.manager, { session: "test", ref: 1 });
  assert.equal(hoverHarness.actions[0].type, "hover");
  assert.equal(hoverHarness.commands.some((entry) => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mousePressed"), false);

  const dragHarness = harness();
  await interactions.dragDrop(dragHarness.manager, { session: "test", sourceRef: 1, targetRef: 2 });
  const moves = dragHarness.commands.filter((entry) => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mouseMoved");
  assert.ok(moves.some((entry) => entry.params.buttons === 1));
  assert.ok(dragHarness.commands.some((entry) => entry.params.type === "mousePressed" && entry.params.button === "left"));
  assert.ok(dragHarness.commands.some((entry) => entry.params.type === "mouseReleased" && entry.params.button === "left"));
  assert.equal(dragHarness.actions[0].type, "dragDrop");
});
