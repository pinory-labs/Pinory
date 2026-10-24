import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopRuntime, waitForRuntimeCleanup } from "./stop-runtime.mjs";

const root = mkdtempSync(join(tmpdir(), "pi-browser-chrome-"));
process.env.PINORY_AGENT_DIR = join(root, "userdata", ".pi");
process.env.PINORY_PROJECT_DIR = root;
const { BrowserManager, discoverChrome } = await import(`../../resources/extensions/pinory-browser/lib/browser-manager.mjs?chrome=${Date.now()}`);
const { probeIdentity } = await import(`../../resources/extensions/pinory-browser/lib/identity.mjs?chrome=${Date.now()}`);
const { state, click, scroll, typeText, uploadFile, selectOptionSelector, setCheckedSelector } = await import(`../../resources/extensions/pinory-browser/lib/interactions.mjs?chrome=${Date.now()}`);
const { getAccount, normalizeAccount, saveAccount } = await import(`../../resources/extensions/pinory-browser/lib/storage.mjs?chrome=${Date.now()}`);
const { replayWorkflow, resumeWorkflow, startRecording, stopRecording, workflowSave } = await import(`../../resources/extensions/pinory-browser/lib/workflow.mjs?chrome=${Date.now()}`);

test.after(async () => {
  await new Promise((resolve) => setTimeout(resolve, 2500));
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

test("managed Chrome can expose state and perform indexed actions", { timeout: 180000, skip: !discoverChrome() }, async () => {
  let frameUrl;
  let mainUrl;
  const server = createServer((request, response) => {
    if (request.url === "/download") {
      response.writeHead(200, { "content-type": "text/plain", "content-disposition": "attachment; filename=plugin-download.txt" });
      response.end("download-ok");
      return;
    }
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (request.url === "/popup") {
      response.end('<!doctype html><title>Popup Result</title><main>Popup ready</main>');
      return;
    }
    if (request.url === "/frame") {
      response.end(`<!doctype html><title>Cross Origin Frame</title><button id="frame-go" onclick="document.body.dataset.clicked='yes'">Frame Go</button><iframe src="${mainUrl}/frame-cross-nested" style="display:block;width:320px;height:100px;margin-top:20px"></iframe>`);
      return;
    }
    if (request.url === "/frame-cross-nested") {
      response.end('<!doctype html><title>Nested Cross Origin Frame</title><button id="nested-cross-go" onclick="document.body.dataset.clicked=\'yes\'">Nested Cross Go</button>');
      return;
    }
    if (request.url === "/frame-same") {
      response.end('<!doctype html><title>Same Origin Frame</title><button id="same-frame-go" onclick="document.body.dataset.clicked=\'yes\'">Same Frame Go</button><input id="same-upload" type="file"><iframe src="/frame-nested" style="display:block;width:320px;height:100px;margin-top:20px"></iframe>');
      return;
    }
    if (request.url === "/frame-nested") {
      response.end('<!doctype html><title>Nested Frame</title><button id="nested-go" onclick="document.body.dataset.clicked=\'yes\'">Nested Go</button>');
      return;
    }
    if (request.url === "/challenge") {
      response.end('<!doctype html><title>Security Verification</title><main id="captcha">Verify you are human</main>');
      return;
    }
    if (request.url === "/login-mode") {
      response.end(`<!doctype html><title>Login</title>
        <button id="captcha-login">验证码登录</button>
        <div id="tcaptcha_transform_dy" style="position:absolute;top:-1000000px;opacity:0;width:300px;height:155px">
          <iframe id="tcaptcha_iframe_dy" style="width:300px;height:150px"></iframe>
        </div>`);
      return;
    }
    response.end(`<!doctype html><title>Plugin Test</title>
      <input id="name"><button id="go" onclick="document.body.dataset.clicked='yes'">Go</button>
      <input id="upload" type="file"><button id="dialog" onclick="document.body.dataset.confirmed=String(confirm('Proceed?'))">Dialog</button>
      <a id="download" href="/download" download>Download</a>
      <button id="hover-trigger">Hover menu</button><button id="hover-action" style="display:none">Hover action</button>
      <input id="key-input" aria-label="Keyboard input"><select id="status"><option value="new">New</option><option value="disabled" disabled>Disabled</option><option value="ready">Ready</option></select>
      <select id="controlled-status"><option value="draft">Draft</option><option value="published">Published</option></select>
      <label style="display:inline-flex;align-items:center;gap:4px"><input id="agree" type="checkbox"> Agree</label>
      <label id="controlled-radio-container" class="controlled-option" style="display:inline-flex;align-items:center;gap:4px"><input id="controlled-radio" type="radio" name="controlled" aria-checked="false"> Controlled radio</label>
      <button id="double-action">Double</button><button id="right-action">Right</button>
      <div id="drag-source" draggable="true" role="button" tabindex="0" style="width:100px;height:36px;background:#ddd">Drag source</div>
      <div id="drop-target" role="button" tabindex="0" style="width:140px;height:60px;background:#eee;margin-left:180px">Drop target</div>
      <button id="popup-action">Open popup</button>
      <section class="sku-block is-hidden" style="display:none"><h3>SKU Alpha</h3><div class="tier-card"><b>VIP</b><div class="field-row"><label>Amount</label><input class="anchor-amount"></div></div></section>
      <section class="sku-block"><h3>SKU Alpha</h3><div class="tier-card"><b>Basic</b><div class="field-row"><label>Amount</label><input class="anchor-amount"></div></div><div class="tier-card"><b>VIP</b><div class="field-row"><label>Ratio</label><input class="anchor-amount"></div><div class="field-row"><label>Amount</label><input class="anchor-amount"></div></div></section>
      <section class="sku-block"><h3>SKU Beta</h3><div class="tier-card"><b>VIP</b><div class="field-row"><label>Amount</label><input class="anchor-amount"></div></div></section>
      <iframe id="cross-frame" src="${frameUrl}" style="display:block;width:500px;height:180px;margin-top:180px"></iframe>
      <iframe id="same-frame" src="/frame-same" style="display:block;width:500px;height:180px;margin-top:20px"></iframe>
      <div style="height:2400px"></div><button id="offscreen-action" onclick="document.body.dataset.offscreenClicked='yes'">Offscreen action</button>
      <script>
        const shadowHost = document.createElement('shadow-widget');
        shadowHost.style.cssText = 'position:fixed;left:400px;top:100px;width:120px;height:40px;z-index:99';
        document.body.append(shadowHost);
        const shadowRoot = shadowHost.attachShadow({mode: 'open'});
        shadowRoot.innerHTML = '<button id="shadow-go">Shadow</button>';
        shadowRoot.querySelector('#shadow-go').addEventListener('click', () => document.body.dataset.shadowClicked = 'yes');
        document.querySelector('#hover-trigger').addEventListener('mouseenter', () => { document.querySelector('#hover-action').style.display = 'inline-block'; document.body.dataset.hovered = 'yes'; });
        document.querySelector('#key-input').addEventListener('keydown', event => { if (event.key === 'Enter') document.body.dataset.keyPressed = 'yes'; });
        document.querySelector('#status').addEventListener('change', event => { document.body.dataset.selected = event.target.value; });
        document.querySelector('#controlled-status').addEventListener('change', event => {
          const current = event.target;
          current.selectedIndex = 0;
          setTimeout(() => {
            const replacement = current.cloneNode(true);
            replacement.selectedIndex = 1;
            current.replaceWith(replacement);
            document.body.dataset.controlledSelectReplaced = 'yes';
          }, 900);
        }, {once: true});
        document.querySelector('#agree').addEventListener('change', event => { document.body.dataset.checked = String(event.target.checked); });
        document.querySelector('#controlled-radio').addEventListener('change', event => {
          const current = event.target;
          current.checked = false;
          current.setAttribute('aria-checked', 'false');
          document.querySelector('#controlled-radio-container').classList.add('committed');
          setTimeout(() => {
            const replacement = current.cloneNode(true);
            replacement.checked = true;
            replacement.setAttribute('aria-checked', 'true');
            current.replaceWith(replacement);
            document.body.dataset.controlledRadioReplaced = 'yes';
          }, 900);
        }, {once: true});
        document.querySelector('#double-action').addEventListener('dblclick', () => { document.body.dataset.doubleClicked = 'yes'; });
        document.querySelector('#right-action').addEventListener('contextmenu', event => { event.preventDefault(); document.body.dataset.rightClicked = 'yes'; });
        document.querySelector('#drag-source').addEventListener('dragstart', event => { event.dataTransfer.setData('text/plain', 'dragged'); });
        document.querySelector('#drop-target').addEventListener('dragover', event => event.preventDefault());
        document.querySelector('#drop-target').addEventListener('drop', event => { event.preventDefault(); document.body.dataset.dropped = event.dataTransfer.getData('text/plain'); });
        document.querySelector('#popup-action').addEventListener('click', () => window.open('/popup', '_blank'));
        window.inputEvents = [];
        const input = document.querySelector('#name');
        for (const type of ['keydown','keyup','input','compositionstart','compositionupdate','compositionend']) {
          input.addEventListener(type, event => window.inputEvents.push({type, key: event.key || '', data: event.data || ''}));
        }
      </script>`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}`;
  mainUrl = url;
  frameUrl = `http://localhost:${address.port}/frame`;
  const manager = new BrowserManager();
  const secondManager = new BrowserManager();
  try {
    const launched = await manager.launch({ session: "test", mode: "chrome", url, headed: false });
    assert.equal(launched.target.url, `${url}/`);
    const launchTabs = await manager.tabs("test");
    assert.equal(launchTabs.filter((tab) => tab.url === "about:blank").length, 0, JSON.stringify(launchTabs));
    const captured = await state(manager, "test", 80);
    assert.match(captured.text, /Plugin Test/);
    const identity = await probeIdentity(manager, "test");
    assert.equal(identity.browser.webdriver, false);
    assert.equal(identity.browser.timezone.length > 0, true);
    assert.equal(identity.browser.canvas.hash.length, 8);
    const runtime = manager.get("test");
    const inputRef = [...runtime.refs.entries()].find(([, item]) => item.selector === "#name")?.[0];
    const buttonRef = [...runtime.refs.entries()].find(([, item]) => item.selector === "#go")?.[0];
    const uploadRef = [...runtime.refs.entries()].find(([, item]) => item.selector === "#upload")?.[0];
    const dialogRef = [...runtime.refs.entries()].find(([, item]) => item.selector === "#dialog")?.[0];
    const downloadRef = [...runtime.refs.entries()].find(([, item]) => item.selector === "#download")?.[0];
    const shadowRef = [...runtime.refs.entries()].find(([, item]) => item.shadow)?.[0];
    const frames = await manager.frames("test");
    assert.ok(Array.isArray(frames));
    assert.ok(inputRef);
    assert.ok(buttonRef);
    assert.ok(uploadRef);
    assert.ok(dialogRef);
    assert.ok(downloadRef);
    assert.ok(shadowRef);
    await typeText(manager, { session: "test", ref: inputRef, text: "Alice测试", typingStyle: "precise" });
    const typedValue = await runtime.connection.send("Runtime.evaluate", { expression: "document.querySelector('#name').value", returnByValue: true });
    assert.equal(typedValue.result.value, "Alice测试");
    await runtime.connection.send("Runtime.evaluate", { expression: "globalThis.pointerEvents=[];for(const name of ['mousedown','mouseup','click'])document.addEventListener(name,e=>pointerEvents.push({name,target:e.target.id||e.target.tagName,x:e.clientX,y:e.clientY}),true)" });
    let checked;
    try { checked = await setCheckedSelector(manager, "test", "label:has(#agree)", true, { sensitive: true, confirm: true }); }
    catch (error) {
      const diagnostic = await runtime.connection.send("Runtime.evaluate", { expression: "JSON.stringify({events:pointerEvents,scroll:[scrollX,scrollY],label:document.querySelector('label:has(#agree)').getBoundingClientRect().toJSON(),input:document.querySelector('#agree').getBoundingClientRect().toJSON()})", returnByValue: true });
      throw new Error(`${error.message}; pointer diagnostics=${diagnostic.result.value}`, { cause: error });
    }
    assert.deepEqual({ checked: checked.checked, changed: checked.changed }, { checked: true, changed: true });
    const checkedAgain = await setCheckedSelector(manager, "test", "label:has(#agree)", true, { sensitive: true, confirm: true });
    assert.deepEqual({ checked: checkedAgain.checked, changed: checkedAgain.changed }, { checked: true, changed: false });
    let controlledChecked;
    const previousInteractionMode = runtime.interactionMode;
    runtime.interactionMode = "direct";
    const controlledStartedAt = Date.now();
    try {
      controlledChecked = await setCheckedSelector(manager, "test", "label:has(#controlled-radio)", true);
    } finally {
      runtime.interactionMode = previousInteractionMode;
    }
    assert.deepEqual({ checked: controlledChecked.checked, changed: controlledChecked.changed }, { checked: true, changed: true });
    assert.ok(Date.now() - controlledStartedAt >= 800);
    const controlledState = await runtime.connection.send("Runtime.evaluate", {
      expression: "({checked:document.querySelector('#controlled-radio').checked,replaced:document.body.dataset.controlledRadioReplaced,containerClass:document.querySelector('#controlled-radio-container').className})",
      returnByValue: true
    });
    assert.deepEqual(controlledState.result.value, { checked: true, replaced: "yes", containerClass: "controlled-option committed" });
    runtime.interactionMode = "direct";
    const controlledSelectStartedAt = Date.now();
    let controlledSelected;
    try {
      controlledSelected = await selectOptionSelector(manager, "test", "#controlled-status", { value: "published" });
    } finally {
      runtime.interactionMode = previousInteractionMode;
    }
    assert.deepEqual({ value: controlledSelected.value, index: controlledSelected.index }, { value: "published", index: 1 });
    assert.ok(Date.now() - controlledSelectStartedAt >= 800);
    const controlledSelectState = await runtime.connection.send("Runtime.evaluate", {
      expression: "({value:document.querySelector('#controlled-status').value,replaced:document.body.dataset.controlledSelectReplaced})",
      returnByValue: true
    });
    assert.deepEqual(controlledSelectState.result.value, { value: "published", replaced: "yes" });
    await click(manager, { session: "test", ref: buttonRef });
    await click(manager, { session: "test", ref: shadowRef });
    const shadowClicked = await runtime.connection.send("Runtime.evaluate", { expression: "document.body.dataset.shadowClicked", returnByValue: true });
    assert.equal(shadowClicked.result.value, "yes");

    const uploadPath = join(root, "upload-test.txt");
    writeFileSync(uploadPath, "upload-ok");
    const uploaded = await uploadFile(manager, { session: "test", ref: uploadRef, filePath: uploadPath });
    assert.equal(uploaded.fileName, "upload-test.txt");
    const uploadValue = await runtime.connection.send("Runtime.evaluate", {
      expression: "document.querySelector('#upload').files[0]?.name",
      returnByValue: true
    });
    assert.equal(uploadValue.result.value, "upload-test.txt");

    const dialogClick = await click(manager, { session: "test", ref: dialogRef });
    assert.equal(dialogClick.dialog?.type, "confirm", JSON.stringify({ dialogClick, dialog: manager.dialogState("test"), events: manager.events("test", false).events.slice(-5) }));
    const dialogState = await state(manager, "test", 20);
    assert.match(dialogState.text, /dialog=open type=confirm/);
    const openingEvents = manager.events("test", false).events;
    assert.ok(openingEvents.some((event) => event.type === "dialog_opened"), JSON.stringify(openingEvents));
    const handled = await manager.handleDialog("test", { accept: false });
    assert.equal(handled.accepted, false);
    await waitUntil(() => manager.dialogState("test").open === false, 2000);
    const dialogEvents = manager.events("test", true).events;
    assert.ok(dialogEvents.some((event) => event.type === "dialog_opened"));
    assert.ok(dialogEvents.some((event) => event.type === "dialog_closed"));

    await click(manager, { session: "test", ref: downloadRef });
    await waitUntil(() => manager.events("test", false).events.some((event) => event.type === "download_progress" && event.state === "completed"), 5000);
    const downloadEvents = manager.events("test", true).events;
    assert.ok(downloadEvents.some((event) => event.type === "download_started" && event.suggestedFilename === "plugin-download.txt"));
    assert.equal(existsSync(join(runtime.downloadDir, "plugin-download.txt")), true);

    process.env.WORKFLOW_UPLOAD_PATH = uploadPath;
    workflowSave({ workflow: {
      version: 1,
      name: "Common Interaction Matrix",
      parameters: { upload_path: { type: "string", required: true, sensitive: true } },
      steps: [
        { id: "hover-menu", type: "hover", locator: "#hover-trigger" },
        { id: "wait-hover-action", type: "waitForSelector", locator: "#hover-action", timeoutMs: 5000 },
        { id: "press-enter", type: "pressKey", locator: "#key-input", key: "Enter" },
        { id: "select-ready", type: "selectOption", locator: "#status", option: { value: "ready" } },
        { id: "wait-ready", type: "waitForState", locator: "#status", property: "value", expected: "ready", stableMs: 150, timeoutMs: 5000 },
        { id: "check-agree", type: "check", locator: "#agree" },
        { id: "uncheck-agree", type: "uncheck", locator: "#agree" },
        { id: "recheck-agree", type: "check", locator: "#agree" },
        { id: "double-action", type: "doubleClick", locator: "#double-action" },
        { id: "right-action", type: "rightClick", locator: "#right-action" },
        { id: "drag-action", type: "dragDrop", sourceLocator: "#drag-source", targetLocator: "#drop-target" },
        { id: "upload-file", type: "upload", locator: "#upload", path: { $param: "upload_path" }, sensitive: true },
        { id: "open-dialog", type: "click", locator: "#dialog" },
        { id: "accept-dialog", type: "dialog", action: "accept" },
        { id: "start-download", type: "click", locator: "#download" },
        { id: "wait-download", type: "downloadWait", fileName: "plugin-download.txt", timeoutMs: 10000 },
        { id: "open-popup", type: "click", locator: "#popup-action" },
        { id: "wait-popup", type: "popupWait", urlContains: "/popup", titleContains: "Popup Result", switchTo: false, timeoutMs: 10000 },
        {
          id: "click-offscreen-target-plan",
          type: "click",
          locator: {
            version: 1,
            candidates: [{ strategy: "selector", value: "#offscreen-action" }],
            expected: { tag: "button", text: "Offscreen action" }
          },
          timeoutMs: 30000
        }
      ],
      outputs: {}
    } });
    const interactionRun = await replayWorkflow(manager, {
      session: "test",
      name: "Common Interaction Matrix",
      parameters: { upload_path: { env: "WORKFLOW_UPLOAD_PATH" } },
      confirmSensitive: true,
      totalTimeoutMs: 120000
    });
    assert.equal(interactionRun.status, "completed");
    assert.equal(interactionRun.completedSteps, 19);
    const interactionResult = await runtime.connection.send("Runtime.evaluate", {
      expression: "({hovered:document.body.dataset.hovered,keyPressed:document.body.dataset.keyPressed,selected:document.body.dataset.selected,checked:document.body.dataset.checked,doubleClicked:document.body.dataset.doubleClicked,rightClicked:document.body.dataset.rightClicked,dropped:document.body.dataset.dropped,confirmed:document.body.dataset.confirmed,upload:document.querySelector('#upload').files[0]?.name,offscreenClicked:document.body.dataset.offscreenClicked,offscreenVisible:(()=>{const r=document.querySelector('#offscreen-action').getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight})()})",
      returnByValue: true
    });
    assert.deepEqual(interactionResult.result.value, {
      hovered: "yes", keyPressed: "yes", selected: "ready", checked: "true", doubleClicked: "yes", rightClicked: "yes", dropped: "dragged", confirmed: "true", upload: "upload-test.txt", offscreenClicked: "yes", offscreenVisible: true
    });
    delete process.env.WORKFLOW_UPLOAD_PATH;

    workflowSave({ workflow: {
      version: 1,
      name: "Anchored Target And Popup Return",
      parameters: { sku: { type: "string", required: true }, amount: { type: "string", required: true } },
      targets: {
        amount: {
          version: 1,
          candidates: [{
            strategy: "anchor",
            main: { selector: { strategy: "selector", value: "input.anchor-amount" }, kind: "input", filters: { visible: true } },
            anchors: [
              { name: "sku", formula: "$(this).closest('.sku-block').find(\"*:contains('{sku}')\")", params: { sku: { $param: "sku" } } },
              { name: "tier", formula: "$(this).closest('.tier-card').find(\"*:contains('VIP')\")" },
              { name: "field", formula: "$(this).closest('.field-row').find(\"label:contains('Amount')\")" }
            ]
          }]
        }
      },
      steps: [
        { id: "anchor-type", type: "type", targetRef: "amount", value: { $param: "amount" }, typingStyle: "precise" },
        { id: "open-return-popup", type: "click", locator: "#popup-action" },
        { id: "switch-return-popup", type: "popupWait", urlContains: "/popup", titleContains: "Popup Result", switchTo: true, timeoutMs: 10000 },
        { id: "close-return-popup", type: "closePage", returnUrlContains: "/", timeoutMs: 10000 }
      ],
      outputs: {}
    } });
    const anchorRun = await replayWorkflow(manager, {
      session: "test",
      name: "Anchored Target And Popup Return",
      parameters: { sku: "SKU Alpha", amount: "45.27" },
      totalTimeoutMs: 60000
    });
    assert.equal(anchorRun.status, "completed");
    assert.equal(manager.get("test").target.url, `${url}/`);
    const anchoredValues = await manager.get("test").connection.send("Runtime.evaluate", {
      expression: "[...document.querySelectorAll('input.anchor-amount')].map(input=>input.value)",
      returnByValue: true
    });
    assert.equal(anchoredValues.result.value.filter((item) => item === "45.27").length, 1);

    await scroll(manager, { session: "test", direction: "down", amount: 900 });
    const value = await runtime.connection.send("Runtime.evaluate", {
      expression: "({value: document.querySelector('#name').value, clicked: document.body.dataset.clicked, scrollY, events: window.inputEvents})",
      returnByValue: true
    });
    assert.equal(value.result.value.value, "Alice测试");
    assert.equal(value.result.value.clicked, "yes");
    assert.ok(value.result.value.scrollY > 0);
    assert.ok(value.result.value.events.filter((event) => event.type === "keydown").length >= 5);
    assert.ok(value.result.value.events.some((event) => event.type.startsWith("composition")));

    let frameList = [];
    try {
      await waitUntil(async () => {
        frameList = await manager.frames("test");
        return frameList.some((frame) => frame.kind === "oopif" && frame.attached);
      }, 5000);
    } catch {
      throw new Error(`OOPIF did not attach: ${JSON.stringify({ frameList, events: manager.events("test", false).events.slice(-10) })}`);
    }
    const frame = frameList.find((item) => item.kind === "oopif" && item.attached);
    assert.ok(frame);
    await manager.switchFrame("test", frame.id);
    const frameState = await state(manager, "test", 20);
    assert.match(frameState.text, /Cross Origin Frame/);
    const frameRuntime = manager.get("test");
    const frameButtonRef = [...frameRuntime.refs.entries()].find(([, item]) => item.selector === "#frame-go")?.[0];
    assert.ok(frameButtonRef);
    await click(manager, { session: "test", ref: frameButtonRef });
    const frameInteraction = await manager.ensureInteraction("test");
    const frameClicked = await frameInteraction.connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    assert.equal(frameClicked.result.value, "yes");

    await waitUntil(async () => (await manager.frames("test")).some((item) => item.kind === "oopif" && item.url?.includes("/frame-cross-nested")), 5000);
    const nestedCrossFrame = (await manager.frames("test")).find((item) => item.kind === "oopif" && item.url?.includes("/frame-cross-nested"));
    assert.ok(nestedCrossFrame);
    await manager.switchFrame("test", nestedCrossFrame.id);
    const nestedCrossState = await state(manager, "test", 20);
    assert.match(nestedCrossState.text, /Nested Cross Origin Frame/);
    const nestedCrossButtonRef = [...manager.get("test").refs.entries()].find(([, item]) => item.selector === "#nested-cross-go")?.[0];
    assert.ok(nestedCrossButtonRef);
    await click(manager, { session: "test", ref: nestedCrossButtonRef });
    const nestedCrossClicked = await (await manager.ensureInteraction("test")).connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    assert.equal(nestedCrossClicked.result.value, "yes");
    await manager.switchFrame("test");

    const sameFrame = (await manager.frames("test")).find((item) => item.kind === "same-process" && item.url?.includes("/frame-same"));
    assert.ok(sameFrame);
    await manager.switchFrame("test", sameFrame.id);
    const sameFrameState = await state(manager, "test", 20);
    assert.match(sameFrameState.text, /Same Origin Frame/);
    const sameFrameButtonRef = [...manager.get("test").refs.entries()].find(([, item]) => item.selector === "#same-frame-go")?.[0];
    assert.ok(sameFrameButtonRef);
    startRecording(manager, { session: "test", name: "Frame Click" });
    await click(manager, { session: "test", ref: sameFrameButtonRef });
    const recordedFrameWorkflow = stopRecording(manager, { session: "test", save: true });
    assert.equal(recordedFrameWorkflow.version, 1);
    assert.equal(recordedFrameWorkflow.steps[0].frame.version, 1);
    assert.equal(JSON.stringify(recordedFrameWorkflow).includes(sameFrame.id), false);
    const sameInteraction = await manager.ensureInteraction("test");
    const sameClicked = await sameInteraction.connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    if (sameClicked.result.value !== "yes") {
      const localRect = await sameInteraction.connection.send("Runtime.evaluate", { expression: "(() => { const r = document.querySelector('#same-frame-go').getBoundingClientRect(); return {x:r.x,y:r.y,width:r.width,height:r.height}; })()", returnByValue: true });
      const offset = sameInteraction.connection.offset;
      const hit = await manager.get("test").connection.send("Runtime.evaluate", {
        expression: `(() => { const e = document.elementFromPoint(${offset.x + localRect.result.value.x + localRect.result.value.width / 2}, ${offset.y + localRect.result.value.y + localRect.result.value.height / 2}); return {tag:e?.tagName,id:e?.id,scrollY}; })()`,
        returnByValue: true
      });
      assert.fail(JSON.stringify({ sameClicked: sameClicked.result.value, offset, localRect: localRect.result.value, hit: hit.result.value }));
    }
    await sameInteraction.connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked = ''", returnByValue: true });
    await manager.switchFrame("test");
    await replayWorkflow(manager, { session: "test", name: "Frame Click" });
    const replayedFrameClick = await (await manager.ensureInteraction("test")).connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    assert.equal(replayedFrameClick.result.value, "yes");
    await state(manager, "test", 20);
    const sameFrameUploadRef = [...manager.get("test").refs.entries()].find(([, item]) => item.selector === "#same-upload")?.[0];
    assert.ok(sameFrameUploadRef);
    const sameUploaded = await uploadFile(manager, { session: "test", ref: sameFrameUploadRef, filePath: uploadPath });
    assert.equal(sameUploaded.fileName, "upload-test.txt");
    const sameUploadValue = await (await manager.ensureInteraction("test")).connection.send("Runtime.evaluate", { expression: "document.querySelector('#same-upload').files[0]?.name", returnByValue: true });
    assert.equal(sameUploadValue.result.value, "upload-test.txt");

    const nestedFrame = (await manager.frames("test")).find((item) => item.kind === "same-process" && item.url?.includes("/frame-nested"));
    assert.ok(nestedFrame);
    assert.equal(nestedFrame.parentId, sameFrame.id);
    await manager.switchFrame("test", nestedFrame.id);
    const nestedState = await state(manager, "test", 20);
    assert.match(nestedState.text, /Nested Frame/);
    const nestedButtonRef = [...manager.get("test").refs.entries()].find(([, item]) => item.selector === "#nested-go")?.[0];
    assert.ok(nestedButtonRef);
    await click(manager, { session: "test", ref: nestedButtonRef });
    const nestedClicked = await (await manager.ensureInteraction("test")).connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    assert.equal(nestedClicked.result.value, "yes");
    await manager.get("test").connection.send("Runtime.evaluate", { expression: "document.querySelector('#same-frame').remove()", returnByValue: true });
    await waitUntil(() => manager.get("test").activeFrameTargetId == null, 3000);
    assert.equal(manager.get("test").refs.size, 0);
    assert.ok(manager.events("test", false).events.some((event) => event.type === "frame_detached"));

    workflowSave({ workflow: {
      version: 1,
      name: "Manual Challenge Resume",
      parameters: {},
      steps: [
        { id: "open-challenge", type: "open", url: `${url}/challenge` },
        { id: "verify-manual-result", type: "assertUrl", expected: `${url}/login-mode` }
      ],
      outputs: {}
    } });
    const pausedRun = await replayWorkflow(manager, { session: "test", name: "Manual Challenge Resume" });
    assert.equal(pausedRun.status, "waiting_for_user");
    assert.equal(pausedRun.challenge.strength, "strong");
    await manager.open("test", `${url}/login-mode`);
    const resumedRun = await resumeWorkflow(manager, { runId: pausedRun.runId, session: "test", action: "continue" });
    assert.equal(resumedRun.status, "completed");
    assert.equal(resumedRun.completedSteps, 2);
    assert.equal(resumedRun.runId, pausedRun.runId);
    const inactiveCaptchaState = await state(manager, "test", 20);
    assert.equal(inactiveCaptchaState.data.challenge, null);
    assert.match(inactiveCaptchaState.text, /验证码登录/);

    await stopRuntime(manager, "test");
    await manager.launch({ session: "direct", mode: "chrome", url, headed: false, interactionMode: "direct" });
    const directState = await state(manager, "direct", 20);
    const directRuntime = manager.get("direct");
    const directInputRef = [...directRuntime.refs.entries()].find(([, item]) => item.selector === "#name")?.[0];
    await typeText(manager, { session: "direct", ref: directInputRef, text: "Direct", typingStyle: "natural" });
    const directValue = await directRuntime.connection.send("Runtime.evaluate", {
      expression: "({value: document.querySelector('#name').value, keydowns: window.inputEvents.filter(event => event.type === 'keydown').length})",
      returnByValue: true
    });
    assert.deepEqual(directValue.result.value, { value: "Direct", keydowns: 3 });
    const privateState = await state(manager, "direct", 20);
    assert.equal(privateState.text.includes("Direct"), false);

    workflowSave({ workflow: {
      version: 1,
      name: "Unified Browser Integration",
      parameters: { query: { type: "string", required: true, sensitive: false } },
      steps: [
        { id: "fill-name", type: "type", locator: { version: 1, candidates: [{ strategy: "selector", value: "#name" }], expected: { tag: "input", role: "textbox" } }, value: { $param: "query" }, clear: true, typingStyle: "precise" },
        { id: "click-go", type: "click", locator: { version: 1, candidates: [{ strategy: "selector", value: "#missing" }, { strategy: "role", role: "button", name: "Go" }], expected: { tag: "button", role: "button", text: "Go" } }, maxAttempts: 2 },
        { id: "assert-name", type: "assertValue", locator: "#name", expected: { $param: "query" } },
        { id: "extract-name", type: "extractValue", locator: "#name", saveAs: "entered" },
        { id: "confirm-value", type: "if", condition: { op: "eq", left: { $var: "entered" }, right: { $param: "query" } }, then: [{ id: "small-scroll", type: "scroll", direction: "down", amount: 50 }], else: [] }
      ],
      outputs: { entered: { $var: "entered" } }
    } });
    const unifiedRun = await replayWorkflow(manager, { session: "direct", name: "Unified Browser Integration", parameters: { query: "Unified Workflow" } });
    assert.equal(unifiedRun.status, "completed");
    assert.equal(unifiedRun.outputs.entered, "Unified Workflow");
    assert.equal(unifiedRun.completedSteps, 5);
    const unifiedClicked = await directRuntime.connection.send("Runtime.evaluate", { expression: "document.body.dataset.clicked", returnByValue: true });
    assert.equal(unifiedClicked.result.value, "yes");
    await stopRuntime(manager, "direct");

    saveAccount({ accountId: "shared-profile", mode: "chrome", profileName: "shared-profile" });
    await manager.launch({ session: "shared-a", accountId: "shared-profile", url, headed: false, interactionMode: "direct" });
    await assert.rejects(
      () => secondManager.launch({ session: "shared-b", accountId: "shared-profile", url, headed: false, interactionMode: "direct" }),
      /Profile shared-profile is locked/
    );
    await stopRuntime(manager, "shared-a");
    await secondManager.launch({ session: "shared-b", accountId: "shared-profile", url, headed: false, interactionMode: "direct" });
    const crashedRuntime = secondManager.get("shared-b");
    await closeBrowserOutsideManager(crashedRuntime.cdpUrl);
    // External browser exit has the same bounded asynchronous Profile cleanup
    // contract as Stop. Verify actual cleanup, not just the CDP socket closing.
    await waitForRuntimeCleanup(secondManager, crashedRuntime);
    await manager.launch({ session: "shared-recovered", accountId: "shared-profile", url, headed: false, interactionMode: "direct" });
    await stopRuntime(manager, "shared-recovered");

    const disposableAccount = normalizeAccount({
      accountId: "disposable-test",
      mode: "chrome",
      profileName: "disposable-test-profile",
      allowedDomains: ["127.0.0.1"]
    });
    await manager.launch({
      session: "disposable",
      mode: "chrome",
      url,
      headed: false,
      interactionMode: "direct",
      transientAccount: disposableAccount,
      disposable: true
    });
    const disposableProfile = manager.get("disposable").profileDir;
    assert.equal(existsSync(disposableProfile), true);
    await stopRuntime(manager, "disposable");
    assert.equal(existsSync(disposableProfile), false, JSON.stringify({ profile: disposableProfile,
      remaining: existsSync(disposableProfile) ? readdirSync(disposableProfile, { recursive: true }) : [] }));
  } finally {
    try { await manager.stop("test"); } catch { /* Best effort. */ }
    try { await manager.stop("direct"); } catch { /* Best effort. */ }
    try { await manager.stop("shared-a"); } catch { /* Best effort. */ }
    try { await manager.stop("shared-recovered"); } catch { /* Best effort. */ }
    try { await manager.stop("disposable"); } catch { /* Best effort. */ }
    try { await secondManager.stop("shared-b"); } catch { /* Best effort. */ }
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
});

test("browser launch interaction mode overrides account defaults and controls actual typing", { timeout: 90000, skip: !discoverChrome() }, async (t) => {
  const { callTool, manager } = await import("../../resources/extensions/pinory-browser/lib/tools.mjs");
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><title>Interaction Mode Test</title><input id="mode-input">
      <script>
        window.keydowns = [];
        document.querySelector('#mode-input').addEventListener('keydown', event => window.keydowns.push(event.key));
      </script>`);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  saveAccount({ accountId: "mode-direct", mode: "chrome", interactionMode: "direct" });
  saveAccount({ accountId: "mode-humanized", mode: "chrome", interactionMode: "humanized" });
  t.after(async () => {
    try {
      if (manager.sessions.has("mode-test")) await stopRuntime(manager, "mode-test");
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });

  const cases = [
    { name: "humanized overrides a direct account", args: { accountId: "mode-direct", interactionMode: "humanized" }, expected: "humanized" },
    { name: "direct overrides a humanized account", args: { accountId: "mode-humanized", interactionMode: "direct" }, expected: "direct" },
    { name: "omitted mode inherits a direct account", args: { accountId: "mode-direct" }, expected: "direct" },
    { name: "omitted mode inherits a humanized account", args: { accountId: "mode-humanized" }, expected: "humanized" },
    { name: "no account defaults to humanized", args: { mode: "chrome" }, expected: "humanized" }
  ];
  for (const { name, args, expected } of cases) {
    await t.test(name, async () => {
      try {
        const launched = await callTool("browser_launch", { session: "mode-test", url, headed: false, confirm: true, ...args });
        assert.equal(launched.interactionMode, expected);
        await state(manager, "mode-test", 20);
        const runtime = manager.get("mode-test");
        const ref = [...runtime.refs.entries()].find(([, item]) => item.selector === "#mode-input")?.[0];
        assert.ok(ref);
        const typed = await callTool("browser_type", { session: "mode-test", ref, text: "Mode", clear: false, typingStyle: "precise" });
        assert.equal(typed.interactionMode, expected);
        const observed = await runtime.connection.send("Runtime.evaluate", {
          expression: "({ value: document.querySelector('#mode-input').value, keydowns: window.keydowns })",
          returnByValue: true
        });
        assert.equal(observed.result.value.value, "Mode");
        assert.deepEqual(observed.result.value.keydowns, expected === "humanized" ? ["M", "o", "d", "e"] : []);
        if (args.accountId) {
          assert.equal(getAccount(args.accountId).interactionMode, args.accountId === "mode-direct" ? "direct" : "humanized");
        }
      } finally {
        if (manager.sessions.has("mode-test")) await stopRuntime(manager, "mode-test");
      }
    });
  }
});

async function closeBrowserOutsideManager(cdpUrl) {
  const version = await fetch(`${cdpUrl}/json/version`).then((response) => response.json());
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.send(JSON.stringify({ id: 1, method: "Browser.close" }));
}

async function waitUntil(predicate, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("condition did not become true before timeout");
}
