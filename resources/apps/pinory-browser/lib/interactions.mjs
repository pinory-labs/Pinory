import { statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { assertNoChallenge, detectChallenge, focusPage, taskAwarePause, waitForPageSettled } from "./behavior.mjs";
import { evaluate, listPageTargets } from "./cdp.mjs";
import { capturePageState, resolveElement, resolveNodeExpression } from "./page-state.mjs";
import { createPostconditionError, waitForPostcondition } from "./postconditions.mjs";
import { bezierPoints, randomBetween, randomInt, sleep } from "./timing.mjs";
import { safeArtifactPath } from "./storage.mjs";
import { assertSecretOrigin } from "./secret-origin.mjs";

const semanticStateTimeoutMs = 3000;
const semanticStatePollMs = 75;
const semanticStateStableMs = 150;

export async function state(manager, session, maxElements) {
  const current = manager.get(session);
  if (current.dialog) {
    const dialog = current.dialog;
    return {
      text: `dialog=open type=${dialog.type ?? "unknown"}${dialog.message ? ` message=${String(dialog.message).replace(/\s+/g, " ").slice(0, 500)}` : ""}`,
      data: { url: current.target?.url, title: current.target?.title, dialog }
    };
  }
  const runtime = await manager.ensureInteraction(session);
  runtime.refs = new Map();
  const result = await capturePageState(runtime.connection, maxElements);
  const challenge = await detectChallenge(runtime.connection);
  runtime.refs = result.refs;
  result.state.challenge = challenge;
  const challengeLine = challenge
    ? `\nchallenge=${challenge.strength}${challenge.strength === "weak" ? " evidence-only" : " automation-stopped"}`
    : "";
  return {
    text: `${result.text}${challengeLine}`,
    data: result.state
  };
}

export async function click(manager, options) {
  return await pointerClick(manager, { ...options, actionType: "click", button: "left", clickCount: 1 });
}

export async function doubleClick(manager, options) {
  return await pointerClick(manager, { ...options, actionType: "doubleClick", button: "left", clickCount: 2 });
}

export async function rightClick(manager, options) {
  return await pointerClick(manager, { ...options, actionType: "rightClick", button: "right", clickCount: 1 });
}

async function pointerClick(manager, { session, ref, sensitive = false, confirm = false, record = true, actionType, button, clickCount, waitForReadiness = true }) {
  if (sensitive && !confirm) throw new Error(`sensitive ${actionType} requires confirm=true`);
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  const element = getRef(runtime, ref);
  const beforeClick = {
    targetId: runtime.target?.id ?? null,
    url: runtime.target?.url ?? null,
    eventSequence: Number(runtime.eventSequence ?? 0)
  };
  const { target, pointerMoves } = await positionPointerForInteraction(runtime, element);
  const humanized = runtime.interactionMode !== "direct";
  let releasePromise;
  for (let count = 1; count <= clickCount; count += 1) {
    await runtime.connection.send("Input.dispatchMouseEvent", { type: "mousePressed", x: target.x, y: target.y, button, clickCount: count });
    if (humanized) await sleep(randomInt(55, 145));
    releasePromise = runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: target.x, y: target.y, button, clickCount: count });
    if (count < clickCount) {
      await releasePromise;
      if (humanized) await sleep(randomInt(70, 180));
    }
  }
  const dialogProbe = new AbortController();
  let releaseOrDialog;
  try {
    releaseOrDialog = await Promise.race([
      releasePromise.then(() => "released"),
      waitForDialog(runtime, 750, dialogProbe.signal).then((opened) => opened ? "dialog" : "released")
    ]);
  } finally {
    dialogProbe.abort();
  }
  const dialogOpened = releaseOrDialog === "dialog" || (waitForReadiness && releaseOrDialog === "released" && await waitForDialog(runtime, 750));
  runtime.mouse = target;
  if (record) manager.record(session, { type: actionType, selector: element.selector, locator: locatorForElement(element), sensitive: Boolean(sensitive), frame: runtime.activeFrameLocator ?? null });
  if (dialogOpened || runtime.dialog) {
    releasePromise.catch(() => {});
    return { clicked: true, action: actionType, ref: Number(ref), selector: element.selector, dialog: runtime.dialog, interactionMode: runtime.interactionMode ?? "humanized", pointerMoves };
  }
  await releasePromise;
  // A workflow's next explicit wait owns readiness and challenge detection.
  // Waiting here first can consume the entire lifetime of a success toast.
  if (!waitForReadiness) {
    return { clicked: true, action: actionType, ref: Number(ref), selector: element.selector,
      interactionMode: runtime.interactionMode ?? "humanized", pointerMoves, pauseMs: 0 };
  }
  const outcome = await settleAfterPointerAction(runtime, beforeClick);
  if (outcome.sameTarget && outcome.connectionUsable) {
    // A challenge check is still part of every browser action, but it must not
    // keep an already completed click pending while the old document is being
    // replaced. A later browser_state call will perform the check again.
    await boundedCall(() => assertNoChallenge(runtime.connection), 1200, undefined);
  }
  const pauseMs = humanized && outcome.sameTarget && outcome.settled?.settled
    ? await boundedCall(() => taskAwarePause(runtime.connection, "click"), 1200, 0)
    : 0;
  return {
    clicked: true,
    action: actionType,
    ref: Number(ref),
    selector: element.selector,
    interactionMode: runtime.interactionMode ?? "humanized",
    pointerMoves,
    settled: outcome.settled,
    navigation: outcome.navigation,
    targetId: outcome.targetId,
    pauseMs
  };
}

/**
 * Navigation starts while the mouse command is still being acknowledged by
 * Chrome surprisingly often (especially on pages that replace the document
 * during a click). Keep the click result tied to a bounded observation window
 * and never wait indefinitely on the connection for the old document.
 */
async function settleAfterPointerAction(runtime, before) {
  const timeoutMs = 4500;
  const deadline = Date.now() + timeoutMs;
  let settled = { settled: false, elapsed: 0, readyState: "unknown" };
  let navigation = "none";
  let targetId = before.targetId;
  let connectionUsable = true;
  const settlePromise = waitForPageSettled(runtime.connection, { timeoutMs: 3000, quietMs: 300 })
    .catch(() => ({ settled: false, elapsed: 0, readyState: "unknown" }));
  const first = await Promise.race([
    settlePromise,
    sleep(Math.max(1, deadline - Date.now())).then(() => ({ settled: false, elapsed: timeoutMs, readyState: "timeout", timedOut: true }))
  ]);
  settled = first;
  const newEvents = (runtime.events ?? []).filter((event) => Number(event.id ?? 0) > before.eventSequence);
  const created = [...newEvents].reverse().find((event) => event.type === "target_created" && event.targetId && event.targetId !== before.targetId);
  if (created) {
    navigation = "new_target";
    targetId = created.targetId;
  }
  if (runtime.cdpUrl) {
    const targets = await boundedCall(() => runtime.endpoint?.pages() ?? listPageTargets(runtime.cdpUrl), 700, []);
    const current = targets.find((target) => target.id === before.targetId);
    if (!current && before.targetId) {
      navigation = navigation === "new_target" ? navigation : "target_destroyed";
      connectionUsable = false;
    } else if (current) {
      targetId = current.id;
      if (before.url && current.url && before.url !== current.url) navigation = navigation === "new_target" ? navigation : "same_target";
      runtime.target = { ...runtime.target, id: current.id, url: current.url, title: current.title };
    }
  }
  if (!settled.settled && navigation === "none") navigation = "pending";
  return { settled, navigation, targetId, connectionUsable, sameTarget: Boolean(before.targetId && targetId === before.targetId && connectionUsable) };
}

async function boundedCall(operation, timeoutMs, fallback) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), Math.max(1, timeoutMs)); })
    ]);
  } catch (error) {
    if (fallback !== undefined) return fallback;
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function positionPointerForInteraction(runtime, element) {
  await scrollElementHumanized(runtime, element, false);
  await ensureActionableForInteraction(runtime, element);
  let rect = await resolveElement(runtime.connection, element);
  const humanized = runtime.interactionMode !== "direct";
  let pointerMoves = 0, lastState;
  for (let attempt = 0; attempt < 3; attempt++) {
    const target = pointerTarget(rect);
    if (humanized) {
      pointerMoves += await movePointer(runtime, target, rect);
      await sleep(randomInt(80, 260));
    } else {
      await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y, button: "none" });
      pointerMoves++;
    }
    runtime.mouse = target;
    // Hover handlers can change layout while the pointer travels. Correct the
    // position before any press, so a correction never repeats a business action.
    lastState = await ensureActionableForInteraction(runtime, element);
    const current = await resolveElement(runtime.connection, element);
    if (boxesAreStable(rect, current)) return { target, pointerMoves };
    rect = current;
  }
  throw actionabilityError("element moved repeatedly during pointer movement", element.selector, lastState);
}

export async function typeText(manager, {
  session,
  ref,
  text,
  sensitive = false,
  confirm = false,
  recordAs,
  clear = true,
  typingStyle = "natural",
  expectedSecretOrigin,
  signal
}) {
  if (sensitive && !confirm) throw new Error("sensitive input requires confirm=true");
  const runtime = await manager.ensureInteraction(session);
  await assertSecretOrigin(runtime.connection, expectedSecretOrigin, signal);
  if (runtime.recording && sensitive && !recordAs) throw new Error("recordAs is required when recording sensitive input");
  await assertNoChallenge(runtime.connection);
  const element = getRef(runtime, ref);
  await scrollElementHumanized(runtime, element, false);
  await ensureActionableForInteraction(runtime, element, { editable: true });
  const focusClick = await click(manager, { session, ref, sensitive, confirm, record: false });
  await assertSecretOrigin(runtime.connection, expectedSecretOrigin, signal);
  let keyEvents = clear ? await clearFocusedInput(runtime.connection) : 0;

  let value = String(text);
  const humanized = runtime.interactionMode !== "direct";
  const style = sensitive || typingStyle === "precise" ? "precise" : "natural";
  const correctionIndex = humanized ? chooseCorrectionIndex(value, style) : -1;
  if (!humanized) {
    await assertSecretOrigin(runtime.connection, expectedSecretOrigin, signal);
    await runtime.connection.send("Input.insertText", { text: value });
  } else {
    for (let index = 0; index < value.length; index += 1) {
      await assertSecretOrigin(runtime.connection, expectedSecretOrigin, signal);
      const character = value[index];
      if (index === correctionIndex) {
        keyEvents += await dispatchCharacter(runtime.connection, nearbyCharacter(character));
        await sleep(randomInt(90, 240));
        keyEvents += await dispatchBackspace(runtime.connection);
        await sleep(randomInt(70, 180));
      }
      keyEvents += await dispatchCharacter(runtime.connection, character);
      await sleep(character === " " ? randomInt(70, 190) : randomInt(38, 155));
    }
  }

  manager.record(session, {
    type: "type",
    selector: element.selector,
    locator: locatorForElement(element),
    value: recordAs || sensitive ? { parameter: recordAs ?? parameterNameForElement(element) } : { literal: value },
    sensitive: Boolean(sensitive),
    clear: Boolean(clear),
    typingStyle: style,
    frame: runtime.activeFrameLocator ?? null
  });
  const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 2500, quietMs: 250 });
  await assertNoChallenge(runtime.connection);
  const pauseMs = humanized ? await taskAwarePause(runtime.connection, "input") : 0;
  const characters = value.length;
  value = "";
  return {
    typed: true,
    ref: Number(ref),
    ...(!sensitive ? { characters, keyEvents } : {}),
    pointerMoves: focusClick.pointerMoves,
    recordedAs: recordAs,
    typingStyle: style,
    interactionMode: runtime.interactionMode ?? "humanized",
    corrected: correctionIndex >= 0,
    settled,
    pauseMs
  };
}

export async function hover(manager, { session, ref, record = true }) {
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  const element = getRef(runtime, ref);
  await scrollElementHumanized(runtime, element, false);
  await ensureActionableForInteraction(runtime, element);
  const rect = await resolveElement(runtime.connection, element);
  const target = pointerTarget(rect);
  if (runtime.interactionMode !== "direct") {
    await movePointer(runtime, target, rect);
    await sleep(randomInt(180, 520));
  } else {
    await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: target.x, y: target.y, button: "none" });
  }
  runtime.mouse = target;
  if (record) manager.record(session, { type: "hover", selector: element.selector, locator: locatorForElement(element), frame: runtime.activeFrameLocator ?? null });
  await assertNoChallenge(runtime.connection);
  return { hovered: true, ref: Number(ref), selector: element.selector, interactionMode: runtime.interactionMode ?? "humanized" };
}

export async function pressKey(manager, { session, key, ref, sensitive = false, confirm = false, record = true }) {
  if (sensitive && !confirm) throw new Error("sensitive key press requires confirm=true");
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  let element;
  if (ref !== undefined) {
    element = getRef(runtime, ref);
    await scrollElementHumanized(runtime, element, false);
    await ensureActionableForInteraction(runtime, element);
    await focusElement(runtime.connection, element.selector);
  }
  const normalized = normalizeKeyChord(key);
  await dispatchKeyChord(runtime.connection, normalized, runtime.interactionMode !== "direct");
  if (record) manager.record(session, { type: "pressKey", key: normalized, selector: element?.selector, locator: element ? locatorForElement(element) : undefined, sensitive: Boolean(sensitive), frame: runtime.activeFrameLocator ?? null });
  const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 2500, quietMs: 200 });
  await assertNoChallenge(runtime.connection);
  return { pressed: true, key: normalized, ref: ref === undefined ? undefined : Number(ref), settled, interactionMode: runtime.interactionMode ?? "humanized" };
}

export async function selectOption(manager, { session, ref, value, label, index, recordAs, sensitive = false, confirm = false, record = true }) {
  if (sensitive && !confirm) throw new Error("sensitive option selection requires confirm=true");
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  const element = getRef(runtime, ref);
  const details = await elementDetails(runtime.connection, element.selector);
  if (details.tag !== "select") throw new Error("ref is not a select element");
  if (details.multiple) throw new Error("multi-select elements are not supported by deterministic keyboard selection");
  const selectors = [value !== undefined, label !== undefined, index !== undefined].filter(Boolean).length;
  if (selectors !== 1) throw new Error("select_option requires exactly one of value, label, or index");
  let targetIndex;
  if (index !== undefined) {
    targetIndex = Number(index);
  } else {
    const matches = details.options.filter((option) => value !== undefined ? option.value === String(value) : option.label === String(label));
    if (matches.length > 1) throw new Error("select option is ambiguous; use index to disambiguate");
    targetIndex = matches[0]?.index ?? -1;
  }
  if (!Number.isInteger(targetIndex) || targetIndex < 0 || targetIndex >= details.options.length) throw new Error("select option was not found");
  if (details.options[targetIndex].disabled) throw new Error("select option is disabled");
  const enabledIndexes = details.options.filter((option) => !option.disabled).map((option) => option.index);
  const targetPosition = enabledIndexes.indexOf(targetIndex);
  await click(manager, { session, ref, record: false });
  const humanized = runtime.interactionMode !== "direct";
  await dispatchKeyChord(runtime.connection, "Home", humanized);
  for (let optionIndex = 0; optionIndex < targetPosition; optionIndex += 1) {
    await dispatchKeyChord(runtime.connection, "ArrowDown", humanized);
  }
  await dispatchKeyChord(runtime.connection, "Enter", humanized);
  const verification = await waitForPostcondition(
    () => elementDetails(runtime.connection, element.selector, { allowMissing: true, allowDisabled: true }),
    (current) => current.tag === "select" && current.selectedIndex === targetIndex,
    { timeoutMs: semanticStateTimeoutMs, pollMs: semanticStatePollMs, stableMs: semanticStateStableMs }
  );
  if (!verification.matched) {
    throw createPostconditionError({
      action: "selectOption",
      condition: "selectedIndex",
      selector: element.selector,
      locator: locatorForElement(element),
      expected: { selectedIndex: targetIndex },
      before: selectionState(details),
      result: { ...verification, value: selectionState(verification.value) }
    });
  }
  const selected = details.options[targetIndex];
  if (record) manager.record(session, {
    type: "selectOption",
    selector: element.selector,
    locator: locatorForElement(element),
    option: recordAs ? { parameter: recordAs } : { value: selected.value, label: selected.label, index: targetIndex },
    sensitive: Boolean(sensitive),
    frame: runtime.activeFrameLocator ?? null
  });
  await assertNoChallenge(runtime.connection);
  return { selected: true, ref: Number(ref), value: selected.value, label: selected.label, index: targetIndex, recordedAs: recordAs };
}

export async function setChecked(manager, { session, ref, checked, sensitive = false, confirm = false, record = true }) {
  if (sensitive && !confirm) throw new Error(`sensitive ${checked ? "check" : "uncheck"} requires confirm=true`);
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  const element = getRef(runtime, ref);
  const before = await elementDetails(runtime.connection, element.selector);
  if (before.tag !== "input" || !["checkbox", "radio"].includes(before.type)) throw new Error("ref is not a checkbox or radio input");
  const desired = Boolean(checked);
  if (before.type === "radio" && !desired) throw new Error("radio inputs cannot be unchecked directly; select a different radio option");
  let verification = { matched: true, value: before, waitedMs: 0, samples: 1, missingSamples: 0, stableMs: semanticStateStableMs };
  if (before.checked !== desired) {
    await click(manager, { session, ref, record: false });
    verification = await waitForPostcondition(
      () => elementDetails(runtime.connection, element.selector, { allowMissing: true, allowDisabled: true }),
      (current) => current.tag === "input" && ["checkbox", "radio"].includes(current.type) && current.checked === desired,
      { timeoutMs: semanticStateTimeoutMs, pollMs: semanticStatePollMs, stableMs: semanticStateStableMs }
    );
  }
  const after = verification.value;
  if (!verification.matched || after?.checked !== desired) {
    throw createPostconditionError({
      action: desired ? "check" : "uncheck",
      condition: "checked",
      selector: element.selector,
      locator: locatorForElement(element),
      expected: { checked: desired },
      before: checkedState(before),
      result: { ...verification, value: checkedState(after) }
    });
  }
  const type = desired ? "check" : "uncheck";
  if (record) manager.record(session, { type, selector: element.selector, locator: locatorForElement(element), sensitive: Boolean(sensitive), frame: runtime.activeFrameLocator ?? null });
  return { checked: after.checked, changed: before.checked !== after.checked, ref: Number(ref) };
}

export async function dragDrop(manager, { session, sourceRef, targetRef, sensitive = false, confirm = false, record = true }) {
  if (sensitive && !confirm) throw new Error("sensitive drag and drop requires confirm=true");
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  const source = getRef(runtime, sourceRef);
  const targetElement = getRef(runtime, targetRef);
  await scrollElementHumanized(runtime, source, false);
  await scrollElementHumanized(runtime, targetElement, false);
  await ensureActionableForInteraction(runtime, source);
  await ensureActionableForInteraction(runtime, targetElement);
  const sourceRect = await resolveElement(runtime.connection, source);
  const targetRect = await resolveElement(runtime.connection, targetElement);
  const start = pointerTarget(sourceRect);
  const end = pointerTarget(targetRect);
  const humanized = runtime.interactionMode !== "direct";
  if (humanized) await movePointer(runtime, start, sourceRect);
  else await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: start.x, y: start.y, button: "none" });
  if (humanized) await sleep(randomInt(100, 280));
  await runtime.connection.send("Input.dispatchMouseEvent", { type: "mousePressed", x: start.x, y: start.y, button: "left", buttons: 1, clickCount: 1 });
  if (humanized) await sleep(randomInt(90, 220));
  const points = bezierPoints(start, end, humanized ? randomInt(18, 32) : 3);
  for (const point of points) {
    await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y, button: "left", buttons: 1 });
    if (humanized) await sleep(randomInt(8, 24));
  }
  if (humanized) await sleep(randomInt(120, 320));
  await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: end.x, y: end.y, button: "left", buttons: 0, clickCount: 1 });
  runtime.mouse = end;
  if (record) manager.record(session, {
    type: "dragDrop",
    sourceSelector: source.selector,
    sourceLocator: locatorForElement(source),
    targetSelector: targetElement.selector,
    targetLocator: locatorForElement(targetElement),
    sensitive: Boolean(sensitive),
    frame: runtime.activeFrameLocator ?? null
  });
  const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 4000, quietMs: 300 });
  await assertNoChallenge(runtime.connection);
  return { dragged: true, sourceRef: Number(sourceRef), targetRef: Number(targetRef), settled, interactionMode: runtime.interactionMode ?? "humanized" };
}

export async function scrollIntoView(manager, { session, ref, record = true }) {
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  const element = getRef(runtime, ref);
  const result = await scrollElementHumanized(runtime, element, true);
  if (record) manager.record(session, { type: "scrollIntoView", selector: element.selector, locator: locatorForElement(element), frame: runtime.activeFrameLocator ?? null });
  return { scrolledIntoView: true, ref: Number(ref), selector: element.selector, ...result };
}

export async function scroll(manager, { session, direction = "down", amount = 600 }) {
  const runtime = await manager.ensureInteraction(session);
  await assertNoChallenge(runtime.connection);
  await focusPage(runtime.connection);
  const distance = Math.max(50, Math.min(3000, Number(amount) || 600));
  const sign = direction === "up" ? -1 : 1;
  const humanized = runtime.interactionMode !== "direct";
  const steps = humanized ? randomInt(6, 10) : 1;
  const weights = humanized ? easedWeights(steps) : [1];
  for (let index = 0; index < steps; index += 1) {
    await runtime.connection.send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x: runtime.mouse.x,
      y: runtime.mouse.y,
      deltaX: 0,
      deltaY: sign * distance * weights[index]
    });
    if (humanized) await sleep(index === steps - 1 ? randomInt(100, 240) : randomInt(35, 125));
  }

  let reviewed = false;
  if (humanized && distance >= 700 && Math.random() < 0.14) {
    const correction = randomInt(20, Math.min(70, Math.round(distance * 0.08)));
    await sleep(randomInt(180, 420));
    await runtime.connection.send("Input.dispatchMouseEvent", {
      type: "mouseWheel", x: runtime.mouse.x, y: runtime.mouse.y, deltaX: 0, deltaY: -sign * correction
    });
    await sleep(randomInt(180, 460));
    await runtime.connection.send("Input.dispatchMouseEvent", {
      type: "mouseWheel", x: runtime.mouse.x, y: runtime.mouse.y, deltaX: 0, deltaY: sign * correction
    });
    reviewed = true;
  }

  manager.record(session, { type: "scroll", direction, amount: distance, frame: runtime.activeFrameLocator ?? null });
  const settled = await waitForPageSettled(runtime.connection, { timeoutMs: 3000, quietMs: 250 });
  await assertNoChallenge(runtime.connection);
  const pauseMs = humanized ? await taskAwarePause(runtime.connection, "scroll") : 0;
  return { scrolled: true, direction, amount: distance, interactionMode: runtime.interactionMode ?? "humanized", reviewed, settled, pauseMs };
}

export async function waitFor(manager, { session, milliseconds = 1000 }) {
  const runtime = await manager.ensureInteraction(session);
  const duration = Math.max(0, Math.min(30000, Number(milliseconds) || 0));
  let elapsed = 0;
  while (elapsed < duration) {
    await assertNoChallenge(runtime.connection);
    const segment = Math.min(1000, duration - elapsed);
    await sleep(segment);
    elapsed += segment;
  }
  await assertNoChallenge(runtime.connection);
  manager.record(session, { type: "wait", milliseconds: duration });
  return { waited: duration };
}

export async function uploadFile(manager, { session, ref, filePath, recordAs, record = true }) {
  if (!isAbsolute(filePath)) throw new Error("upload path must be absolute");
  let stat;
  try { stat = statSync(filePath); } catch { throw new Error("upload file does not exist"); }
  if (!stat.isFile()) throw new Error("upload path must reference a file");
  const runtime = await manager.ensureInteraction(session);
  if (runtime.recording && !recordAs) throw new Error("recordAs is required when recording an upload");
  const element = getRef(runtime, ref);
  const details = element.tag && element.type ? element : await elementDetails(runtime.connection, element.selector);
  if (details.tag !== "input" || details.type !== "file") throw new Error("ref is not a file input");
  if (typeof runtime.connection.setFileInputFiles === "function") {
    await runtime.connection.setFileInputFiles(resolveNodeExpression(element.selector), [filePath]);
  } else {
    const document = await runtime.connection.send("DOM.getDocument", { depth: -1, pierce: true });
    const matched = await runtime.connection.send("DOM.querySelector", {
      nodeId: document.root.nodeId,
      selector: element.selector
    });
    if (!matched.nodeId) throw new Error("file input is no longer available; call browser_state again");
    await runtime.connection.send("DOM.setFileInputFiles", { files: [filePath], nodeId: matched.nodeId });
  }
  if (record) manager.record(session, {
    type: "upload",
    selector: element.selector,
    locator: locatorForElement(element),
    path: { parameter: recordAs ?? parameterNameForElement({ ...element, type: "upload_path" }) },
    sensitive: true,
    frame: runtime.activeFrameLocator ?? null
  });
  return { uploaded: true, ref: Number(ref), fileName: basename(filePath), bytes: stat.size, recordedAs: recordAs };
}

export async function screenshot(manager, { session, fileName, fullPage = false }) {
  const runtime = await manager.ensureInteraction(session);
  let metrics;
  if (fullPage) metrics = await runtime.connection.send("Page.getLayoutMetrics");
  const result = await runtime.connection.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: Boolean(fullPage),
    clip: fullPage && metrics?.contentSize ? {
      x: 0,
      y: 0,
      width: metrics.contentSize.width,
      height: metrics.contentSize.height,
      scale: 1
    } : undefined
  });
  const outputPath = safeArtifactPath(fileName);
  writeFileSync(outputPath, Buffer.from(result.data, "base64"));
  return { path: outputPath, fullPage: Boolean(fullPage) };
}

export async function clickSelector(manager, session, selector, sensitive = false, confirm = false, options = {}) {
  const runtime = await manager.ensureInteraction(session);
  const temporaryRef = 1000000;
  runtime.refs.set(temporaryRef, { selector });
  try {
    return await click(manager, { ...options, session, ref: temporaryRef, sensitive, confirm });
  } finally {
    runtime.refs.delete(temporaryRef);
  }
}

export async function typeSelector(manager, session, selector, text, options = {}) {
  return await withTemporaryRef(manager, session, selector, 1000001, (ref) => typeText(manager, { session, ref, text, ...options }));
}

export async function hoverSelector(manager, session, selector) {
  return await withTemporaryRef(manager, session, selector, 1000002, (ref) => hover(manager, { session, ref }));
}

export async function pressKeySelector(manager, session, selector, key, options = {}) {
  if (!selector) return await pressKey(manager, { session, key, ...options });
  return await withTemporaryRef(manager, session, selector, 1000003, (ref) => pressKey(manager, { session, ref, key, ...options }));
}

export async function selectOptionSelector(manager, session, selector, option, options = {}) {
  return await withTemporaryRef(manager, session, selector, 1000004, (ref) => selectOption(manager, { session, ref, ...option, ...options }));
}

export async function setCheckedSelector(manager, session, selector, checked, options = {}) {
  return await withTemporaryRef(manager, session, selector, 1000005, (ref) => setChecked(manager, { session, ref, checked, ...options }));
}

export async function doubleClickSelector(manager, session, selector, sensitive = false, confirm = false, options = {}) {
  return await withTemporaryRef(manager, session, selector, 1000006, (ref) => doubleClick(manager, { ...options, session, ref, sensitive, confirm }));
}

export async function rightClickSelector(manager, session, selector, sensitive = false, confirm = false, options = {}) {
  return await withTemporaryRef(manager, session, selector, 1000007, (ref) => rightClick(manager, { ...options, session, ref, sensitive, confirm }));
}

export async function dragDropSelectors(manager, session, sourceSelector, targetSelector, options = {}) {
  const runtime = await manager.ensureInteraction(session);
  const sourceRef = 1000008;
  const targetRef = 1000009;
  runtime.refs.set(sourceRef, { selector: sourceSelector });
  runtime.refs.set(targetRef, { selector: targetSelector });
  try {
    return await dragDrop(manager, { session, sourceRef, targetRef, ...options });
  } finally {
    runtime.refs.delete(sourceRef);
    runtime.refs.delete(targetRef);
  }
}

export async function scrollIntoViewSelector(manager, session, selector) {
  return await withTemporaryRef(manager, session, selector, 1000010, (ref) => scrollIntoView(manager, { session, ref }));
}

export async function uploadSelector(manager, session, selector, filePath) {
  return await withTemporaryRef(manager, session, selector, 1000011, (ref) => uploadFile(manager, { session, ref, filePath, record: false }));
}

async function withTemporaryRef(manager, session, selector, ref, action) {
  const runtime = await manager.ensureInteraction(session);
  runtime.refs.set(ref, { selector });
  try {
    return await action(ref);
  } finally {
    runtime.refs.delete(ref);
  }
}

function pointerTarget(rect) {
  return {
    x: clamp(rect.x + randomBetween(-Math.min(4, rect.width * 0.15), Math.min(4, rect.width * 0.15)), 1, Math.max(1, rect.viewportWidth - 1)),
    y: clamp(rect.y + randomBetween(-Math.min(4, rect.height * 0.15), Math.min(4, rect.height * 0.15)), 1, Math.max(1, rect.viewportHeight - 1))
  };
}

async function focusElement(connection, selector) {
  const result = await evaluate(connection, `(() => { const element = ${resolveNodeExpression(selector)}; if (!element) return false; element.focus({preventScroll:true}); return document.activeElement === element; })()`);
  if (!result) throw new Error("element could not be focused");
}

async function elementDetails(connection, selector, { allowMissing = false, allowDisabled = false } = {}) {
  const result = await evaluate(connection, `(() => {
    const element = ${resolveNodeExpression(selector)};
    if (!element) return null;
    const labelControl = element.tagName === 'LABEL' ? (element.control || element.querySelector('input[type="checkbox"],input[type="radio"]')) : null;
    const subject = labelControl || element;
    const ariaChecked = subject.getAttribute('aria-checked');
    const nativeChecked = typeof subject.checked === 'boolean' ? subject.checked : null;
    const container = element.tagName === 'LABEL' ? element : subject.closest('label,[role="checkbox"],[role="radio"]') || subject.parentElement;
    const containerClass = container ? String(typeof container.className === 'string' ? container.className : container.className?.baseVal || '').slice(0, 300) : '';
    return {
      tag: subject.tagName.toLowerCase(),
      type: subject.type || '',
      disabled: Boolean(subject.disabled || subject.getAttribute('aria-disabled') === 'true'),
      checked: nativeChecked === null ? ariaChecked === 'true' : nativeChecked,
      nativeChecked,
      ariaChecked,
      containerClass,
      multiple: Boolean(subject.multiple),
      selectedIndex: Number.isInteger(subject.selectedIndex) ? subject.selectedIndex : -1,
      value: subject.value ?? '',
      options: subject.tagName === 'SELECT' ? [...subject.options].map((option, index) => ({index, value: option.value, label: String(option.label || option.textContent || '').replace(/\\s+/g, ' ').trim(), disabled: Boolean(option.disabled)})) : []
    };
  })()`);
  if (!result && allowMissing) return null;
  if (!result) throw new Error("element is no longer available; call browser_state again");
  if (result.disabled && !allowDisabled) throw new Error("element is disabled");
  return result;
}

function checkedState(details) {
  if (!details) return null;
  return {
    controlType: String(details.type ?? ""),
    checked: typeof details.checked === "boolean" ? details.checked : null,
    nativeChecked: typeof details.nativeChecked === "boolean" ? details.nativeChecked : null,
    ariaChecked: details.ariaChecked ?? null,
    containerClass: String(details.containerClass ?? "")
  };
}

function selectionState(details) {
  if (!details) return null;
  return { controlType: String(details.tag ?? ""), selectedIndex: Number.isInteger(details.selectedIndex) ? details.selectedIndex : -1 };
}

async function ensureActionableForInteraction(runtime, element, options = {}) {
  try {
    return await ensureActionable(runtime, element, options);
  } catch (error) {
    if (error?.code !== "BROWSER_ACTIONABILITY" || !/element is covered and cannot receive pointer events/.test(String(error?.message ?? error))) throw error;
    await scrollElementHumanized(runtime, element, false, { reframeIfCovered: true });
    try {
      return await ensureActionable(runtime, element, options);
    } catch (retryError) {
      if (retryError?.code === "BROWSER_ACTIONABILITY" && /element is covered and cannot receive pointer events/.test(String(retryError?.message ?? retryError))) throw error;
      throw retryError;
    }
  }
}

async function ensureActionable(runtime, element, { editable = false } = {}) {
  let previous;
  let lastState;
  for (let sample = 0; sample < 6; sample += 1) {
    const state = await evaluate(runtime.connection, `(() => {
      const element = ${resolveNodeExpression(element.selector)};
      const diagnosticKey = Symbol.for('pinory.browserAutomationDiagnostics');
      const diagnosticStore = globalThis[diagnosticKey] || {documentId: String(Date.now()) + '-' + String(Math.random()), nextId: 0, nodes: new WeakMap()};
      if (!globalThis[diagnosticKey]) Object.defineProperty(globalThis, diagnosticKey, {value: diagnosticStore});
      if (!element || !element.isConnected) return {attached:false, nodeIdentity:null, targetCenter:null, hitPoint:null, hitElement:null};
      let nodeId = diagnosticStore.nodes.get(element);
      if (!nodeId) {
        nodeId = ++diagnosticStore.nextId;
        diagnosticStore.nodes.set(element, nodeId);
      }
      const rect = element.getBoundingClientRect();
      let visible = rect.width > 1 && rect.height > 1 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
      for (let node = element; node && visible; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity || 1) <= 0.01 || node.getAttribute('aria-hidden') === 'true') visible = false;
      }
      const root = element.getRootNode();
      const hitTest = typeof root.elementFromPoint === 'function' ? root : document;
      const targetCenter = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
      const hitPoint = visible ? {x: Math.max(0, Math.min(innerWidth - 1, targetCenter.x)), y: Math.max(0, Math.min(innerHeight - 1, targetCenter.y))} : null;
      const hit = hitPoint ? hitTest.elementFromPoint(hitPoint.x, hitPoint.y) : null;
      const hitElement = hit ? {
        tag: String(hit.tagName || '').toLowerCase(),
        id: String(hit.id || ''),
        class: String(typeof hit.className === 'string' ? hit.className : hit.className?.baseVal || '').slice(0, 300)
      } : null;
      const receivesEvents = Boolean(hit && (hit === element || element.contains(hit)));
      const disabled = Boolean(element.disabled || element.getAttribute('aria-disabled') === 'true');
      const inputEditable = element.tagName === 'TEXTAREA' || (element.tagName === 'INPUT' && !['button','submit','reset','checkbox','radio','file','hidden'].includes(element.type));
      const isEditable = Boolean(!disabled && !element.readOnly && (inputEditable || element.isContentEditable));
      return {attached:true,visible,receivesEvents,disabled,editable:isEditable,rect:{x:rect.x,y:rect.y,width:rect.width,height:rect.height},nodeIdentity:{documentId:diagnosticStore.documentId,nodeId},targetCenter,hitPoint,hitElement};
    })()`);
    const domReplaced = Boolean(lastState?.nodeIdentity && (!state?.nodeIdentity
      || lastState.nodeIdentity.documentId !== state.nodeIdentity.documentId
      || lastState.nodeIdentity.nodeId !== state.nodeIdentity.nodeId));
    lastState = {...state, selector: element.selector, domReplaced};
    if (!state?.attached) throw actionabilityError("element is detached; call browser_state again", element.selector, lastState);
    if (!state.visible) throw actionabilityError("element is not visible", element.selector, lastState);
    if (state.disabled) throw actionabilityError("element is disabled", element.selector, lastState);
    if (!state.receivesEvents) throw actionabilityError("element is covered and cannot receive pointer events", element.selector, lastState);
    if (editable && !state.editable) throw actionabilityError("element is not editable", element.selector, lastState);
    if (previous && boxesAreStable(previous, state.rect)) return lastState;
    previous = state.rect;
    await sleep(runtime.interactionMode === "direct" ? 40 : randomInt(55, 110));
  }
  throw actionabilityError("element did not become stable before interaction", element.selector, lastState);
}

function actionabilityError(message, selector, state) {
  const diagnostics = {
    selector: String(selector ?? ""),
    targetCenter: state?.targetCenter ?? null,
    hitPoint: state?.hitPoint ?? null,
    elementFromPoint: state?.hitElement ?? null,
    domReplaced: Boolean(state?.domReplaced)
  };
  const error = new Error(`${message}; diagnostics=${JSON.stringify(diagnostics)}`);
  error.code = "BROWSER_ACTIONABILITY";
  error.diagnostics = diagnostics;
  return error;
}

function boxesAreStable(left, right) {
  return ["x", "y", "width", "height"].every((key) => Math.abs(Number(left?.[key]) - Number(right?.[key])) <= 1);
}

async function scrollElementHumanized(runtime, element, requireVisible, { reframeIfCovered = false } = {}) {
  const humanized = runtime.interactionMode !== "direct";
  let totalX = 0;
  let totalY = 0;
  let usedFallback = false;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const bounds = await evaluate(runtime.connection, `(() => {
      const element = ${resolveNodeExpression(element.selector)};
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      const visible = rect.width>0&&rect.height>0&&rect.bottom>2&&rect.right>2&&rect.top<innerHeight-2&&rect.left<innerWidth-2;
      if (!${reframeIfCovered ? "true" : "false"}) {
        return {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height,viewportWidth:innerWidth,viewportHeight:innerHeight,visible};
      }
      const root = element.getRootNode();
      const hitTest = typeof root.elementFromPoint === 'function' ? root : document;
      const targetCenter = {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
      const hit = visible ? hitTest.elementFromPoint(
        Math.max(0, Math.min(innerWidth - 1, targetCenter.x)),
        Math.max(0, Math.min(innerHeight - 1, targetCenter.y))
      ) : null;
      const pointerTargetHit = Boolean(hit && (hit === element || element.contains(hit)));
      return {left:rect.left,top:rect.top,right:rect.right,bottom:rect.bottom,width:rect.width,height:rect.height,viewportWidth:innerWidth,viewportHeight:innerHeight,visible,covered:visible&&!pointerTargetHit,targetCenter};
    })()`);
    if (!bounds) throw new Error("element is no longer available; call browser_state again");
    if (bounds.visible && (!reframeIfCovered || !bounds.covered)) return { wheelX: Math.round(totalX), wheelY: Math.round(totalY), fallback: usedFallback };
    const deltaY = clamp(bounds.top + bounds.height / 2 - bounds.viewportHeight / 2, -1200, 1200);
    const deltaX = clamp(bounds.left + bounds.width / 2 - bounds.viewportWidth / 2, -800, 800);
    const steps = humanized ? randomInt(5, 9) : 1;
    const weights = humanized ? easedWeights(steps) : [1];
    let wheelTimedOut = false;
    for (const weight of weights) {
      try {
        await runtime.connection.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: clamp(bounds.visible ? bounds.targetCenter.x : runtime.mouse.x, 1, Math.max(1, bounds.viewportWidth - 1)),
          y: clamp(bounds.visible ? bounds.targetCenter.y : runtime.mouse.y, 1, Math.max(1, bounds.viewportHeight - 1)),
          deltaX: deltaX * weight,
          deltaY: deltaY * weight
        });
      } catch (error) {
        if (!/timed out: Input\.dispatchMouseEvent \(mouseWheel\)/.test(String(error?.message ?? error))) throw error;
        wheelTimedOut = true;
        usedFallback = true;
        await evaluate(runtime.connection, `(() => { const element = ${resolveNodeExpression(element.selector)}; if (!element) return false; element.scrollIntoView({block:'center',inline:'center',behavior:'instant'}); return true; })()`);
        break;
      }
      if (humanized) await sleep(randomInt(25, 90));
    }
    if (wheelTimedOut) {
      await sleep(humanized ? randomInt(120, 260) : 40);
      continue;
    }
    totalX += deltaX;
    totalY += deltaY;
    if (humanized) await sleep(randomInt(80, 220));
  }
  if (requireVisible) throw new Error("element did not become visible after bounded humanized scrolling");
  await resolveElement(runtime.connection, element);
  return { wheelX: Math.round(totalX), wheelY: Math.round(totalY), fallback: true };
}

function normalizeKeyChord(value) {
  const aliases = new Map([["ctrl", "Control"], ["control", "Control"], ["alt", "Alt"], ["shift", "Shift"], ["meta", "Meta"], ["cmd", "Meta"], ["command", "Meta"], ["esc", "Escape"], ["space", "Space"]]);
  const raw = String(value ?? "").trim();
  if (!raw || raw.length > 80) throw new Error("key must be a non-empty supported key chord");
  const parts = raw.split("+").map((part) => part.trim()).filter(Boolean);
  if (parts.length < 1 || parts.length > 5) throw new Error("key chord has too many parts");
  const modifiers = [];
  for (const part of parts.slice(0, -1)) {
    const modifier = aliases.get(part.toLowerCase());
    if (!modifier || !["Control", "Alt", "Shift", "Meta"].includes(modifier)) throw new Error(`unsupported key modifier: ${part}`);
    if (!modifiers.includes(modifier)) modifiers.push(modifier);
  }
  const mainRaw = parts.at(-1);
  const main = aliases.get(mainRaw.toLowerCase()) ?? canonicalNamedKey(mainRaw) ?? (mainRaw.length === 1 ? mainRaw : null);
  if (!main || ["Control", "Alt", "Shift", "Meta"].includes(main)) throw new Error(`unsupported key: ${mainRaw}`);
  const order = ["Control", "Alt", "Shift", "Meta"];
  modifiers.sort((left, right) => order.indexOf(left) - order.indexOf(right));
  return [...modifiers, main].join("+");
}

function canonicalNamedKey(value) {
  const names = ["Enter", "Tab", "Escape", "Space", "Backspace", "Delete", "Insert", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
  const exact = names.find((name) => name.toLowerCase() === String(value).toLowerCase());
  if (exact) return exact;
  if (/^f(?:[1-9]|1[0-2])$/i.test(value)) return String(value).toUpperCase();
  return null;
}

async function dispatchKeyChord(connection, chord, humanized) {
  const parts = normalizeKeyChord(chord).split("+");
  const main = parts.pop();
  const modifierDefinitions = {
    Alt: {mask:1, code:"AltLeft", vk:18},
    Control: {mask:2, code:"ControlLeft", vk:17},
    Meta: {mask:4, code:"MetaLeft", vk:91},
    Shift: {mask:8, code:"ShiftLeft", vk:16}
  };
  let modifiers = 0;
  for (const modifier of parts) {
    const definition = modifierDefinitions[modifier];
    modifiers |= definition.mask;
    await connection.send("Input.dispatchKeyEvent", { type:"rawKeyDown", key:modifier, code:definition.code, windowsVirtualKeyCode:definition.vk, nativeVirtualKeyCode:definition.vk, modifiers });
    if (humanized) await sleep(randomInt(25, 80));
  }
  const descriptor = keyEventDescriptor(main, modifiers);
  await connection.send("Input.dispatchKeyEvent", { type:"rawKeyDown", ...descriptor, modifiers });
  if (humanized) await sleep(randomInt(35, 120));
  await connection.send("Input.dispatchKeyEvent", { type:"keyUp", ...descriptor, text:undefined, unmodifiedText:undefined, modifiers });
  for (const modifier of [...parts].reverse()) {
    const definition = modifierDefinitions[modifier];
    modifiers &= ~definition.mask;
    await connection.send("Input.dispatchKeyEvent", { type:"keyUp", key:modifier, code:definition.code, windowsVirtualKeyCode:definition.vk, nativeVirtualKeyCode:definition.vk, modifiers });
    if (humanized) await sleep(randomInt(20, 65));
  }
}

function keyEventDescriptor(key, modifiers) {
  if (key.length === 1) {
    const descriptor = keyDescriptor(key);
    const text = modifiers & (1 | 2 | 4) ? undefined : key;
    return { key, code: descriptor.code, text, unmodifiedText: text, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
  }
  const named = {
    Enter:["Enter",13], Tab:["Tab",9], Escape:["Escape",27], Space:["Space",32], Backspace:["Backspace",8], Delete:["Delete",46], Insert:["Insert",45],
    Home:["Home",36], End:["End",35], PageUp:["PageUp",33], PageDown:["PageDown",34], ArrowUp:["ArrowUp",38], ArrowDown:["ArrowDown",40], ArrowLeft:["ArrowLeft",37], ArrowRight:["ArrowRight",39]
  };
  const [code, vk] = named[key] ?? [key, /^F/.test(key) ? 111 + Number(key.slice(1)) : 0];
  return { key: key === "Space" ? " " : key, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk };
}

async function movePointer(runtime, target, rect) {
  const distance = Math.hypot(target.x - runtime.mouse.x, target.y - runtime.mouse.y);
  let dispatched = 0;
  const useOvershoot = distance > 120 && Math.random() < 0.38;
  const waypoints = [];
  if (useOvershoot) {
    const dx = target.x - runtime.mouse.x;
    const dy = target.y - runtime.mouse.y;
    const length = Math.max(1, Math.hypot(dx, dy));
    const overshoot = randomBetween(5, Math.min(16, distance * 0.08));
    waypoints.push({
      x: clamp(target.x + dx / length * overshoot + randomBetween(-3, 3), 1, Math.max(1, rect.viewportWidth - 1)),
      y: clamp(target.y + dy / length * overshoot + randomBetween(-3, 3), 1, Math.max(1, rect.viewportHeight - 1))
    });
  }
  waypoints.push(target);

  let start = runtime.mouse;
  for (const [index, endpoint] of waypoints.entries()) {
    const count = index === waypoints.length - 1 && useOvershoot ? randomInt(6, 11) : randomInt(14, 24);
    const points = bezierPoints(start, endpoint, count);
    for (const point of points) {
      const x = clamp(point.x, 1, Math.max(1, rect.viewportWidth - 1));
      const y = clamp(point.y, 1, Math.max(1, rect.viewportHeight - 1));
      await runtime.connection.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none" });
      dispatched += 1;
      await sleep(randomInt(5, 15));
    }
    start = endpoint;
    if (index < waypoints.length - 1) await sleep(randomInt(35, 95));
  }
  return dispatched;
}

async function clearFocusedInput(connection) {
  await connection.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 2 });
  await connection.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await connection.send("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2 });
  await connection.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Control", code: "ControlLeft", windowsVirtualKeyCode: 17, nativeVirtualKeyCode: 17, modifiers: 0 });
  return 4 + await dispatchBackspace(connection);
}

async function dispatchBackspace(connection) {
  await connection.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace" });
  await sleep(randomInt(25, 70));
  await connection.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Backspace", code: "Backspace" });
  return 2;
}

async function dispatchCharacter(connection, character) {
  if (/^[\x20-\x7e]$/.test(character)) {
    const descriptor = keyDescriptor(character);
    await connection.send("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: descriptor.key,
      code: descriptor.code,
      text: character,
      unmodifiedText: descriptor.unshifted,
      modifiers: descriptor.modifiers
    });
    await sleep(randomInt(18, 55));
    await connection.send("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: descriptor.key,
      code: descriptor.code,
      modifiers: descriptor.modifiers
    });
    return 2;
  }

  try {
    await connection.send("Input.imeSetComposition", {
      text: character,
      selectionStart: character.length,
      selectionEnd: character.length
    });
    await sleep(randomInt(35, 95));
    await connection.send("Input.insertText", { text: character });
  } catch {
    await connection.send("Input.insertText", { text: character });
  }
  return 0;
}

function keyDescriptor(character) {
  if (/^[a-zA-Z]$/.test(character)) {
    const upper = character.toUpperCase();
    const shifted = character === upper;
    return { key: character, code: `Key${upper}`, unshifted: character.toLowerCase(), modifiers: shifted ? 8 : 0 };
  }
  if (/^[0-9]$/.test(character)) return { key: character, code: `Digit${character}`, unshifted: character, modifiers: 0 };
  if (character === " ") return { key: " ", code: "Space", unshifted: " ", modifiers: 0 };
  const punctuation = {
    ".": ["Period", 0], ",": ["Comma", 0], "-": ["Minus", 0], "_": ["Minus", 8],
    "=": ["Equal", 0], "+": ["Equal", 8], "/": ["Slash", 0], "?": ["Slash", 8],
    ";": ["Semicolon", 0], ":": ["Semicolon", 8], "'": ["Quote", 0], '"': ["Quote", 8],
    "[": ["BracketLeft", 0], "{": ["BracketLeft", 8], "]": ["BracketRight", 0], "}": ["BracketRight", 8],
    "\\": ["Backslash", 0], "|": ["Backslash", 8], "`": ["Backquote", 0], "~": ["Backquote", 8],
    "!": ["Digit1", 8], "@": ["Digit2", 8], "#": ["Digit3", 8], "$": ["Digit4", 8],
    "%": ["Digit5", 8], "^": ["Digit6", 8], "&": ["Digit7", 8], "*": ["Digit8", 8],
    "(": ["Digit9", 8], ")": ["Digit0", 8]
  };
  const [code = "", modifiers = 0] = punctuation[character] ?? [];
  return { key: character, code, unshifted: character, modifiers };
}

function chooseCorrectionIndex(value, style) {
  if (style !== "natural" || value.length < 10 || Math.random() >= 0.12) return -1;
  const candidates = [...value].map((character, index) => /^[a-zA-Z]$/.test(character) ? index : -1).filter((index) => index > 1 && index < value.length - 2);
  return candidates.length ? candidates[randomInt(0, candidates.length - 1)] : -1;
}

function nearbyCharacter(character) {
  const lower = character.toLowerCase();
  const rows = ["qwertyuiop", "asdfghjkl", "zxcvbnm"];
  for (const row of rows) {
    const index = row.indexOf(lower);
    if (index < 0) continue;
    const nearby = row[index === row.length - 1 ? index - 1 : index + 1];
    return character === character.toUpperCase() ? nearby.toUpperCase() : nearby;
  }
  return character;
}

function easedWeights(count) {
  const raw = Array.from({ length: count }, (_, index) => Math.sin(Math.PI * (index + 0.5) / count));
  const total = raw.reduce((sum, value) => sum + value, 0);
  return raw.map((value) => value / total);
}

async function waitForDialog(runtime, timeoutMs, signal) {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline && !signal?.aborted) {
    if (runtime.dialog) return true;
    try {
      await delay(Math.min(10, Math.max(1, deadline - performance.now())), undefined, { signal });
    } catch (error) {
      if (signal?.aborted) return false;
      throw error;
    }
  }
  return false;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function locatorForElement(element) {
  return element.locator ?? {
    version: 1,
    candidates: [{ strategy: "selector", value: element.selector }],
    expected: {
      tag: element.tag,
      role: element.role || undefined,
      type: element.type || undefined,
      text: element.text ? String(element.text).slice(0, 180) : undefined
    }
  };
}

function parameterNameForElement(element) {
  const selector = String(element.selector ?? "");
  const named = selector.match(/\[name=["']([^"']+)["']\]/)?.[1] ?? selector.match(/^#([a-zA-Z][a-zA-Z0-9_-]*)$/)?.[1];
  const base = String(named || element.type || element.tag || "sensitive_value").toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
  return /^[a-zA-Z_]/.test(base) ? base.slice(0, 64) : `value_${base}`.slice(0, 64);
}

function getRef(runtime, ref) {
  const element = runtime.refs.get(Number(ref));
  if (!element) throw new Error("unknown element ref; call browser_state before interacting");
  return element;
}
