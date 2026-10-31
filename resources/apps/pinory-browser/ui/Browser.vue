<!-- Pinory Browser Display panel. -->
<script setup lang="ts">
import { computed, ref, onMounted, onBeforeUnmount } from "vue";
import { browserRequest, browserTool, screenWsUrl } from "./client.ts";
const props = defineProps<{ projectId: string; active?: boolean }>();
const state = ref<any>({ runtimes: [], tabs: [] }), viewer = ref(""), error = ref(""), busy = ref(false), connecting = ref(false);
const screen = ref<HTMLElement>(), image = ref<HTMLImageElement>(), address = ref(""), settings = ref(false), accounts = ref<any[]>([]), accountId = ref("default"), mode = ref("fingerprint"), seed = ref(""), browserPath = ref(""), environment = ref<any>(null), installing = ref(false);
const held = computed(() => state.value.lease?.heldByCurrentPanel === true);
const pageCrashed = computed(() => state.value.runtime?.pageStatus === "crashed" || state.value.view?.crashed === true);
const addressEditing = ref(false);
const heading = computed(() => pageCrashed.value ? "页面已崩溃 · 任务未自动重跑" : held.value ? "你正在操作 · Agent 已暂停" : state.value.lease?.active ? "另一个窗口正在操作" : "正在观看 · Agent 可以继续");
let rfb: any, disposed = false, polling = false, streamConnecting = false, timer: ReturnType<typeof setTimeout>, renewTimer: ReturnType<typeof setInterval>, generation = 0, streamGeneration = 0, lastLeaseEpoch = -1, reconnects = 0, dialedAt = 0;
let actionQueue = Promise.resolve(), pollRequest: Promise<any> | undefined, pendingActions = 0, keyTimer: ReturnType<typeof setTimeout>;
const pendingKeys: Record<string, unknown>[] = [];
function apply(value: any) {
  const epoch = Number(value.lease?.epoch ?? 0); if (epoch < lastLeaseEpoch) return; lastLeaseEpoch = epoch;
  state.value = { ...state.value, ...value }; if (value.view?.url && !addressEditing.value) address.value = value.view.url;
  if (rfb) rfb.viewOnly = !held.value;
}
async function run(action: string, payload?: Record<string, unknown>) {
  if (disposed || pendingActions >= 16) return;
  pendingActions++; busy.value = true;
  actionQueue = actionQueue.then(async () => {
    if (disposed) return;
    if (pollRequest) await pollRequest.catch(() => {});
    if (["pointer", "wheel", "key"].includes(action)) payload = { ...payload, epoch: state.value.view?.epoch, targetId: state.value.view?.targetId };
    error.value = "";
    try { const value = await browserRequest(props.projectId, action, viewer.value, payload); if (action === "select_session") lastLeaseEpoch = -1; apply(value); if (action === "select_session") { ++streamGeneration; rfb?.disconnect(); rfb = undefined; reconnects = 0; await attach(); } }
    catch (e) { error.value = e instanceof Error ? e.message : String(e); }
  }).finally(() => { pendingActions--; busy.value = pendingActions > 0; });
  return actionQueue;
}
async function connect() {
  if (!props.projectId || disposed) return; connecting.value = true; error.value = ""; const seq = ++generation;
  try {
    ++streamGeneration; rfb?.disconnect(); rfb = undefined; reconnects = 0;
    const value = await browserRequest(props.projectId, "observe", viewer.value || undefined);
    if (disposed || seq !== generation) { void browserRequest(props.projectId, "close_panel", value.viewerId); return; }
    viewer.value = value.viewerId; lastLeaseEpoch = -1; apply(value); await attach(value.ticket);
  } catch (e) { error.value = e instanceof Error ? e.message : String(e); }
  finally { connecting.value = false; }
}
async function attach(ticket?: string) {
  if (state.value.display?.backend !== "rfb" || !screen.value || disposed || streamConnecting) return;
  streamConnecting = true;
  try {
  ticket ??= (await browserRequest(props.projectId, "ticket", viewer.value)).ticket;
  // noVNC is loaded only while watching a Linux visible session. The task viewport stays fixed.
  // @ts-ignore noVNC publishes ES modules without TypeScript declarations.
  const { default: RFB } = await import("@novnc/novnc"); if (disposed) return;
  const seq = ++streamGeneration, ws = new WebSocket(screenWsUrl(ticket!)); ws.binaryType = "arraybuffer";
  let closeCode = 0; ws.addEventListener("close", event => { closeCode = event.code; });
  const client = new RFB(screen.value, ws, { shared: true }); rfb = client;
  client.scaleViewport = true; client.resizeSession = false; client.viewOnly = !held.value; client.focusOnClick = true; client.qualityLevel = 7;
  dialedAt = Date.now();
  client.addEventListener("connect", () => { if (seq === streamGeneration) error.value = ""; });
  client.addEventListener("disconnect", () => {
    if (rfb === client) rfb = undefined;
    if (disposed || seq !== streamGeneration) return;
    if (closeCode === 4000) { state.value.lease = { ...state.value.lease, heldByCurrentPanel: false }; error.value = "另一个窗口已接管，正在恢复观看"; }
    if (closeCode === 4003) { error.value = "观看授权已撤销，请重新连接"; return; }
    reconnects = Date.now() - dialedAt < 5000 ? reconnects + 1 : 1;
    if (reconnects > 3) { error.value = "画面连接已断开，请点重新连接"; return; }
    setTimeout(() => { if (!disposed && seq === streamGeneration) void attach().catch(e => { error.value = String(e); }); }, Math.min(1000 * reconnects, 3000));
  });
  } finally { streamConnecting = false; }
}
async function poll() {
  if (!disposed && viewer.value && !busy.value && !polling && !document.hidden && props.active !== false) {
    polling = true;
    try { pollRequest = browserRequest(props.projectId, "refresh", viewer.value).then(value => { if (!disposed) apply(value); }); await pollRequest; if (!rfb && reconnects <= 3 && state.value.display?.backend === "rfb") await attach(); }
    catch (e) { error.value = e instanceof Error ? e.message : String(e); }
    finally { polling = false; pollRequest = undefined; }
  }
  if (!disposed) timer = setTimeout(poll, state.value.display?.backend === "rfb" ? 3000 : 1000);
}
function pointer(event: PointerEvent) {
  if (!held.value || !image.value || !state.value.view?.metrics) return;
  const rect = image.value.getBoundingClientRect(), m = state.value.view.metrics;
  const scale = Math.min(rect.width / m.viewportWidth, rect.height / m.viewportHeight);
  const x = (event.clientX - rect.left - (rect.width - m.viewportWidth * scale) / 2) / scale;
  const y = (event.clientY - rect.top - (rect.height - m.viewportHeight * scale) / 2) / scale;
  if (x < 0 || y < 0 || x > m.viewportWidth || y > m.viewportHeight) return;
  screen.value?.focus(); void run("pointer", { kind: "click", x, y });
}
function key(event: KeyboardEvent) {
  if (!held.value || state.value.display?.backend === "rfb") return;
  event.preventDefault(); pendingKeys.push({ key: event.key, code: event.code, text: event.key.length === 1 && !event.ctrlKey && !event.metaKey ? event.key : undefined, modifiers: (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0) });
  clearTimeout(keyTimer); keyTimer = setTimeout(flushKeys, 20);
}
function flushKeys() { if (!pendingKeys.length || disposed) return; const events = pendingKeys.splice(0, 32); void run("key", { events }).then(() => { if (pendingKeys.length) flushKeys(); }); }
function wheel(event: WheelEvent) {
  if (!held.value || state.value.display?.backend === "rfb") return;
  event.preventDefault(); void run("wheel", { epoch: state.value.view.epoch, targetId: state.value.view.targetId, deltaX: event.deltaX, deltaY: event.deltaY });
}
function paste(event: ClipboardEvent) {
  if (!held.value || !rfb) return;
  const text = event.clipboardData?.getData("text"); if (text) { event.preventDefault(); rfb.clipboardPasteFrom(text); }
}
async function configure() {
  settings.value = !settings.value; if (!settings.value) return;
  try { const result = await browserTool(props.projectId, "account_list"); accounts.value = result.accounts ?? result.items ?? []; environment.value = await browserTool(props.projectId, "browser_environment"); chooseAccount(); }
  catch (e) { error.value = String(e); }
}
function chooseAccount() {
  const account = accounts.value.find(a => (a.id ?? a.accountId) === accountId.value);
  mode.value = account?.mode ?? "fingerprint"; seed.value = account?.fingerprintSeed === undefined ? "" : String(account.fingerprintSeed); browserPath.value = account?.browserPath ?? "";
}
async function save() {
  busy.value = true;
  try {
    const current = accounts.value.find(a => a.id === accountId.value) ?? {};
    const allowed = ["profileName", "timezone", "locale", "gpuMode", "disableSpoofing", "interactionMode", "viewport", "allowedDomains", "proxyServer", "proxyRef"];
    const fields = Object.fromEntries(allowed.filter(k => current[k] !== undefined).map(k => [k, current[k]]));
    await browserTool(props.projectId, "account_save", { ...fields, accountId: accountId.value, accountScope: "project", mode: mode.value,
      ...(mode.value === "fingerprint" ? { fingerprintSeed: Number(seed.value) } : {}), browserPath: browserPath.value, confirm: true });
    settings.value = false; error.value = "";
  } catch (e) { error.value = String(e); } finally { busy.value = false; }
}
async function install() {
  installing.value = true; error.value = "";
  try { await browserTool(props.projectId, mode.value === "fingerprint" ? "fingerprint_install" : "browser_install", { confirm: true }); environment.value = await browserTool(props.projectId, "browser_environment"); }
  catch (e) { error.value = String(e); } finally { installing.value = false; }
}
onMounted(() => { void connect(); timer = setTimeout(poll, 1000); renewTimer = setInterval(() => { if (held.value && !disposed) void run("renew_control"); }, 20000); });
onBeforeUnmount(() => { disposed = true; ++generation; clearTimeout(timer); clearTimeout(keyTimer); clearInterval(renewTimer); rfb?.disconnect(); if (viewer.value) void browserRequest(props.projectId, "close_panel", viewer.value).catch(() => {}); });
</script>
<template>
  <section class="browser-screen-panel">
    <header class="browser-screen-toolbar"><span>{{ state.runtime?.accountId ? `账号 ${state.runtime.accountId}` : '任务浏览器' }}</span><button title="浏览器与账号设置" @click="configure">⚙</button><button :disabled="connecting || busy" @click="run('refresh')">刷新</button><button :disabled="!state.session || busy" @click="run(held ? 'release_control' : 'take_control')">{{ held ? '交还 Agent' : '接管' }}</button></header>
    <div v-if="state.session" class="browser-screen-status">{{ heading }}<small>{{ state.display?.backend === 'rfb' ? '实时画面' : '截图兼容方式' }}</small></div>
    <div v-if="state.runtimes?.length > 1" class="browser-screen-select"><select :value="state.session" @change="run('select_session', { session: ($event.target as HTMLSelectElement).value })"><option v-for="runtime in state.runtimes" :key="runtime.session" :value="runtime.session">{{ runtime.accountId || '浏览器' }} / {{ runtime.sessionName || runtime.session }} · {{ runtime.session.slice(1, 7) }}</option></select></div>
    <form v-if="state.session" class="browser-screen-address" @submit.prevent="addressEditing = false; run('navigate', {url: address})"><button type="button" :disabled="!held" @click="run('history', {action:'back'})">‹</button><input v-model="address" :readonly="!held" aria-label="网页地址" @focus="addressEditing = true" @blur="addressEditing = false"/><button :disabled="!held">↵</button></form>
    <div v-if="state.tabs?.length > 1" class="browser-screen-tabs"><button v-for="tab in state.tabs" :key="tab.targetId ?? tab.id" :aria-pressed="tab.active" :title="tab.url" @click="run('switch_tab', {targetId: tab.targetId ?? tab.id})">{{ tab.title || '标签页' }}</button></div>
    <div v-if="error" class="browser-screen-error" role="alert">{{ error }} <button @click="connect">重新连接</button></div>
    <div v-if="pageCrashed" class="browser-screen-error" role="alert">页面已崩溃，账号数据仍保留。{{ held ? '确认执行情况后可恢复页面。' : '接管后可恢复页面。' }}<button :disabled="!held || busy" @click="run('history', { action: 'reload' })">恢复页面</button></div>
    <div v-if="settings" class="browser-screen-settings">
      <label>账号<select v-model="accountId" @change="chooseAccount"><option value="default">default（默认）</option><option v-for="a in accounts.filter(a => a.id !== 'default')" :key="a.id" :value="a.id">{{ a.id }}</option></select></label>
      <label>使用哪个浏览器<select v-model="mode"><option value="fingerprint">fingerprint-chromium（固定指纹）</option><option value="chrome">Google Chrome</option></select></label>
      <label v-if="mode === 'fingerprint'">固定指纹 seed<input v-model="seed" inputmode="numeric" placeholder="保留已有数值；新账号填 1–4294967295"/></label>
      <label>浏览器路径（留空自动查找）<input v-model="browserPath" placeholder="chrome.exe 或 Linux chrome 的完整路径"/></label>
      <p>账号保留原 Profile、登录状态和代理。修改浏览器后，在当前任务结束后启动的新会话生效。</p>
      <button :disabled="installing" @click="install">{{ installing ? '正在校验并安装…' : mode === 'fingerprint' ? '安装 / 更新指纹浏览器' : '安装 Chromium' }}</button><button :disabled="busy || installing" @click="save">保存</button>
    </div>
    <div ref="screen" class="browser-screen-canvas" tabindex="0" @keydown="key" @wheel="wheel" @paste="paste">
      <img v-if="state.display?.backend !== 'rfb' && state.view?.image" ref="image" :src="state.view.image" alt="当前任务的浏览器画面" @pointerup="pointer" @error="error = '浏览器图片加载失败，请刷新或重新连接'"/>
      <div v-else-if="!state.session" class="browser-screen-empty"><strong>{{ connecting ? '正在连接…' : '浏览器尚未启动' }}</strong><p>任务使用浏览器时，画面会显示在这里。需要登录或验证时，点击接管；完成后交还 Agent。</p><button @click="configure">选择浏览器</button></div>
    </div>
  </section>
</template>
<style scoped>
.browser-screen-panel{display:flex;flex-direction:column;height:100%;min-width:0;background:var(--panel-bg,var(--bg));color:var(--text-primary);font-size:13px}.browser-screen-toolbar{display:flex;align-items:center;gap:6px;padding:10px;border-bottom:1px solid var(--border-color);flex-wrap:wrap}.browser-screen-toolbar span{flex:1;font-weight:600}.browser-screen-panel button,.browser-screen-panel select,.browser-screen-panel input{font:inherit;color:inherit;background:var(--input-bg,transparent);border:1px solid var(--border-color,#64748b55);border-radius:6px;padding:5px 7px;min-width:0}.browser-screen-panel button{cursor:pointer}.browser-screen-panel button:disabled{opacity:.45;cursor:default}.browser-screen-status{padding:8px 10px;display:flex;justify-content:space-between;gap:5px;flex-wrap:wrap}.browser-screen-status small{opacity:.6}.browser-screen-address{display:flex;gap:4px;padding:4px 10px 8px}.browser-screen-address input{flex:1;font-size:12px}.browser-screen-select{padding:0 10px 5px}.browser-screen-select select{width:100%}.browser-screen-canvas{flex:1;min-height:120px;overflow:hidden;display:flex;align-items:center;justify-content:center;background:#171b24;outline:none;position:relative}.browser-screen-canvas img{width:100%;height:auto;max-height:100%;object-fit:contain;user-select:none}.browser-screen-empty{color:#c4ccd9;text-align:center;padding:24px;max-width:320px;line-height:1.7}.browser-screen-error{padding:10px;background:#f973161a;color:var(--text-primary);overflow-wrap:anywhere}.browser-screen-error button{margin:5px}.browser-screen-settings{padding:12px;display:grid;gap:10px;overflow:auto;max-height:65%}.browser-screen-settings label{display:grid;gap:5px}.browser-screen-settings p{font-size:12px;opacity:.7;margin:0;line-height:1.6}.browser-screen-settings button{justify-self:start}
.browser-screen-panel{--panel-bg:#fff;--text-primary:#172033;--border-color:#d7e0ea;--input-bg:#f8fafc}
:global(.app-shell.dark .browser-screen-panel),:global(html[data-theme='dark'] .browser-screen-panel){--panel-bg:#171e29;--text-primary:#dde4ef;--border-color:#364255;--input-bg:#202937}
.browser-screen-tabs{display:flex;gap:4px;padding:0 10px 8px;overflow-x:auto;flex-shrink:0}.browser-screen-tabs button{max-width:150px;flex-shrink:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.browser-screen-tabs button[aria-pressed='true']{border-color:#6483dc}
.browser-screen-canvas :deep(> div){min-width:0;min-height:0;flex:1}
</style>
