import test from "node:test";
import assert from "node:assert/strict";

const interactions = await import(`../../resources/extensions/pinory-browser/lib/interactions.mjs?action-unit=${Date.now()}`);

function harness({ shiftOnMove = false, continuousShift = false } = {}) {
  const commands = [];
  const actions = [];
  let layoutOffset = 0;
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
        if (method === "Input.dispatchMouseEvent" && params.type === "mouseMoved") {
          if (continuousShift) layoutOffset += 120;
          else if (shiftOnMove) layoutOffset = 160;
        }
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression.includes("return {left:rect.left")) {
          const target = expression.includes("#target");
          return { result: { value: { left: (target ? 300 : 50) + layoutOffset, top: 50, right: (target ? 380 : 130) + layoutOffset, bottom: 90, width: 80, height: 40, viewportWidth: 800, viewportHeight: 600, visible: true } } };
        }
        if (expression.includes("receivesEvents")) {
          const target = expression.includes("#target");
          return { result: { value: { attached: true, visible: true, receivesEvents: true, disabled: false, editable: true, rect: { x: (target ? 300 : 50) + layoutOffset, y: 50, width: 80, height: 40 } } } };
        }
        if (expression.includes("viewportWidth: innerWidth")) {
          const target = expression.includes("#target");
          return { result: { value: { x: (target ? 300 : 50) + layoutOffset, y: 50, width: 80, height: 40, viewportWidth: 800, viewportHeight: 600, disabled: false } } };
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

test("click corrects a target shifted by hover before sending a single press", async () => {
  const { manager, commands } = harness({ shiftOnMove: true });
  await interactions.click(manager, { session: "test", ref: 1 });
  const presses = commands.filter(entry => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mousePressed");
  assert.equal(presses.length, 1);
  assert.ok(presses[0].params.x >= 206 && presses[0].params.x <= 214, JSON.stringify(presses));
});

test("a target that keeps moving never receives a mouse press", async () => {
  const { manager, commands } = harness({ continuousShift: true });
  await assert.rejects(interactions.click(manager, { session: "test", ref: 1 }), /moved repeatedly during pointer movement/);
  assert.equal(commands.filter(entry => entry.method === "Input.dispatchMouseEvent" && entry.params.type === "mousePressed").length, 0);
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

test("click reframes a visible target covered by a fixed footer before dispatching input", async () => {
  let reframed = false;
  let wheelEvents = 0;
  const runtime = {
    interactionMode: "direct",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map([[9, { selector: "#footer-covered", tag: "button", type: "", text: "Custom" }]]),
    connection: {
      async send(method, params = {}) {
        if (method === "Page.bringToFront") return {};
        if (method === "Input.dispatchMouseEvent" && params.type === "mouseWheel") {
          wheelEvents += 1;
          reframed = true;
          return {};
        }
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression.includes("return {left:rect.left")) return { result: { value: {
          left: 120,
          top: reframed ? 280 : 540,
          right: 220,
          bottom: reframed ? 320 : 580,
          width: 100,
          height: 40,
          viewportWidth: 800,
          viewportHeight: 600,
          visible: true,
          covered: !reframed,
          targetCenter: { x: 170, y: reframed ? 300 : 560 }
        } } };
        if (expression.includes("receivesEvents")) return { result: { value: {
          attached: true,
          visible: true,
          receivesEvents: reframed,
          disabled: false,
          editable: false,
          rect: { x: 120, y: reframed ? 280 : 540, width: 100, height: 40 },
          nodeIdentity: { documentId: "document-1", nodeId: 1 },
          targetCenter: { x: 170, y: reframed ? 300 : 560 },
          hitPoint: { x: 170, y: reframed ? 300 : 560 },
          hitElement: reframed
            ? { tag: "button", id: "footer-covered", class: "custom" }
            : { tag: "div", id: "actions", class: "actions fixed" }
        } } };
        if (expression.includes("viewportWidth: innerWidth")) return { result: { value: {
          x: 170,
          y: reframed ? 300 : 560,
          width: 100,
          height: 40,
          viewportWidth: 800,
          viewportHeight: 600,
          disabled: false
        } } };
        if (expression.includes("const timeoutMs")) return { result: { value: { settled: true, elapsed: 1, readyState: "complete" } } };
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    async ensureInteraction() { return runtime; },
    get() { return runtime; },
    record() {}
  };

  const result = await interactions.click(manager, { session: "test", ref: 9 });
  assert.equal(wheelEvents, 1);
  assert.equal(result.clicked, true);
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

test("actionability failures include hit-test diagnostics after a DOM replacement", async () => {
  let actionabilitySamples = 0;
  const runtime = {
    interactionMode: "direct",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map([[7, { selector: "#submit", tag: "button", type: "", text: "Submit" }]]),
    connection: {
      async send(method, params = {}) {
        if (method === "Page.bringToFront") return {};
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression.includes("receivesEvents")) {
          actionabilitySamples += 1;
          const replaced = actionabilitySamples > 1;
          return { result: { value: {
            attached: true,
            visible: true,
            receivesEvents: !replaced,
            disabled: false,
            editable: true,
            rect: { x: 120, y: 80, width: 100, height: 40 },
            nodeIdentity: { documentId: "document-1", nodeId: replaced ? 2 : 1 },
            targetCenter: { x: 170, y: 100 },
            hitPoint: { x: 170, y: 100 },
            hitElement: replaced
              ? { tag: "div", id: "overlay", class: "modal-overlay active" }
              : { tag: "button", id: "submit", class: "primary" }
          } } };
        }
        if (expression.includes("return {left:rect.left")) {
          return { result: { value: {
            left: 120, top: 80, right: 220, bottom: 120, width: 100, height: 40,
            viewportWidth: 800, viewportHeight: 600, visible: true
          } } };
        }
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    async ensureInteraction() { return runtime; },
    get() { return runtime; },
    record() {}
  };

  await assert.rejects(
    interactions.click(manager, { session: "test", ref: 7 }),
    (error) => {
      assert.match(error.message, /element is covered and cannot receive pointer events/);
      const diagnostics = JSON.parse(error.message.match(/diagnostics=(\{.*\})$/)[1]);
      assert.equal(error.code, "BROWSER_ACTIONABILITY");
      assert.deepEqual(error.diagnostics, diagnostics);
      assert.equal(diagnostics.selector, "#submit");
      assert.deepEqual(diagnostics.targetCenter, { x: 170, y: 100 });
      assert.deepEqual(diagnostics.hitPoint, { x: 170, y: 100 });
      assert.deepEqual(diagnostics.elementFromPoint, { tag: "div", id: "overlay", class: "modal-overlay active" });
      assert.equal(diagnostics.domReplaced, true);
      return true;
    }
  );
});

test("semantic postcondition timeouts include bounded native-control diagnostics", async () => {
  const runtime = {
    interactionMode: "direct",
    activeFrameLocator: null,
    mouse: { x: 10, y: 10 },
    refs: new Map([[8, {
      selector: "#plan-radio",
      tag: "input",
      type: "radio",
      text: "Plan",
      locator: { version: 1, candidates: [{ strategy: "selector", value: "#plan-radio" }] }
    }]]),
    connection: {
      async send(method, params = {}) {
        if (method === "Page.bringToFront") return {};
        if (method !== "Runtime.evaluate") return {};
        const expression = params.expression;
        if (expression.includes("const labelControl")) return { result: { value: {
          tag: "input",
          type: "radio",
          disabled: false,
          checked: false,
          nativeChecked: false,
          ariaChecked: "false",
          containerClass: "plan-option pending",
          multiple: false,
          selectedIndex: -1,
          value: "plan",
          options: []
        } } };
        if (expression.includes("return {left:rect.left")) return { result: { value: {
          left: 120, top: 80, right: 220, bottom: 120, width: 100, height: 40,
          viewportWidth: 800, viewportHeight: 600, visible: true
        } } };
        if (expression.includes("receivesEvents")) return { result: { value: {
          attached: true,
          visible: true,
          receivesEvents: true,
          disabled: false,
          editable: false,
          rect: { x: 120, y: 80, width: 100, height: 40 },
          nodeIdentity: { documentId: "document-1", nodeId: 1 },
          targetCenter: { x: 170, y: 100 },
          hitPoint: { x: 170, y: 100 },
          hitElement: { tag: "input", id: "plan-radio", class: "" }
        } } };
        if (expression.includes("viewportWidth: innerWidth")) return { result: { value: {
          x: 120, y: 80, width: 100, height: 40, viewportWidth: 800, viewportHeight: 600, disabled: false
        } } };
        if (expression.includes("const timeoutMs")) return { result: { value: { settled: true, elapsed: 1, readyState: "complete" } } };
        return { result: { value: null } };
      }
    }
  };
  const manager = {
    async ensureInteraction() { return runtime; },
    get() { return runtime; },
    record() {}
  };

  await assert.rejects(
    interactions.setChecked(manager, { session: "test", ref: 8, checked: true }),
    (error) => {
      const diagnostics = error.postconditionDiagnostics;
      assert.equal(error.code, "BROWSER_POSTCONDITION_TIMEOUT");
      assert.equal(diagnostics.action, "check");
      assert.equal(diagnostics.condition, "checked");
      assert.equal(diagnostics.selector, "#plan-radio");
      assert.deepEqual(diagnostics.locator, runtime.refs.get(8).locator);
      assert.deepEqual(diagnostics.expected, { checked: true });
      assert.deepEqual(diagnostics.before, {
        controlType: "radio",
        checked: false,
        nativeChecked: false,
        ariaChecked: "false",
        containerClass: "plan-option pending"
      });
      assert.deepEqual(diagnostics.last, diagnostics.before);
      assert.ok(diagnostics.waitedMs >= 3000);
      assert.ok(diagnostics.samples >= 2);
      assert.equal(diagnostics.missingSamples, 0);
      return true;
    }
  );
});
