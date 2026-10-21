import { createAppClient, type AppHostContext } from "../../resources/extension-runtime/app-client.ts";

let context: AppHostContext | undefined;
const changes: AppHostContext[] = [];
const record = (value: AppHostContext) => { context = value; changes.push(value); };
const client = createAppClient({ name: "keyboard-fixture", uiTools: false, init: record, changed: record });
await client.ready;
document.body.innerHTML = '<input id="search" aria-label="搜索"><button id="plain">普通按钮</button><div id="content"></div>';
Object.assign(document.getElementById("content")!.style, { height: "var(--pinory-usable-height)", boxSizing: "border-box" });
(window as any).keyboardFixture = { context: () => context, changes: () => changes };
