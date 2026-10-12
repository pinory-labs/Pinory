<template>
  <section class="app-host" :class="{ dark }">
    <span v-if="transition" class="app-host-status" role="status">{{ transition === 'reload' ? '正在重载应用…' : '正在刷新界面…' }}</span>
    <span v-else-if="error || operationError" class="app-host-error" role="status">{{ operationError ? '应用操作失败' : invalidated ? '应用连接已失效，页面内容已保留' : reconnecting ? '正在恢复应用连接…' : '应用操作失败' }} <button type="button" @click="emit('details', operationError || error)">查看详情</button></span>
    <iframe ref="frame" class="app-host-frame" :title="connection.definition.label" sandbox="allow-scripts allow-forms allow-downloads" referrerpolicy="no-referrer"></iframe>
  </section>
</template>
<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { AppBridge, PostMessageTransport } from "@modelcontextprotocol/ext-apps/app-bridge";
import type { AppConnection, AppHostEvent } from "../../shared/apps";
import { renderAppResource } from "../../shared/app-resource";
const props = defineProps<{ connection: AppConnection; projectId: string; projectPath: string; sessionId?: string; sessionPending?: boolean; navigation?: Record<string, unknown>; dark?: boolean; active?: boolean; refreshKey?: number; unavailable?: boolean; operationError?: string; transition?: "refresh" | "reload" }>();
const emit = defineEmits<{ ready: []; close: []; compose: [text: string]; dirty: [value: boolean]; invalidated: [message: string]; details: [message: string]; agentWork: [work: Record<string, unknown>] }>();
const frame = ref<HTMLIFrameElement | null>(null), error = ref("");
const invalidated = ref(false), reconnecting = ref(false);
function invalidate(message: string) { invalidated.value = true; error.value = message; controller.abort(); emit("invalidated", message); }
const controller = new AbortController();
let bridge: AppBridge | undefined, mounted = true;
const json = (value: unknown) => JSON.parse(JSON.stringify(value));
const hostContext = () => ({ theme: props.dark ? "dark" as const : "light" as const, displayMode: "fullscreen" as const, availableDisplayModes: ["fullscreen" as const], locale: "zh-CN",
  "pinory": json({ project: { id: props.projectId, path: props.projectPath }, packageId: props.connection.definition.packageId, instanceId: props.connection.instanceId,
    sessionId: props.sessionId, sessionPending: props.sessionPending === true,
    config: props.connection.definition.config.effective, active: props.active !== false, navigation: props.navigation, refreshKey: props.refreshKey,
    httpBaseUrl: new URL("_api/", location.origin + props.connection.sourceUrl).href }) });
async function api(route: string, body: unknown = {}, signal?: AbortSignal) {
  const response = await fetch(`/api/apps/${route}`, { method: "POST", headers: { "Content-Type": "application/json", "x-pinory-app-connection": props.connection.token }, body: JSON.stringify(body), signal: AbortSignal.any([controller.signal, signal ?? AbortSignal.timeout(120_000)]) });
  const value = await response.json();
  if (!response.ok) { if (response.status === 410) invalidate(value.error); throw new Error(value.error ?? `HTTP ${response.status}`); }
  return value;
}
async function publishTools() {
  const tools = bridge!.getAppCapabilities()?.tools ? (await bridge!.listTools({})).tools : [];
  await api("ui", { tools });
}
async function consume(event: AppHostEvent) {
  if (!bridge) return;
  if (event.type === "invalidated") { invalidate("应用已停用或更新"); return; }
  if (event.type === "notification") await bridge.notification(event.notification as any);
  if (event.type === "agent-work") { emit("agentWork", { ...event.work, projectId: props.projectId }); await bridge.notification({ method: "pinory/notifications/agent-work", params: event.work } as any); }
  if (event.type === "ui-call") {
    try { await api("ui", { requestId: event.requestId, result: await bridge.callTool({ name: event.name, arguments: event.arguments }, { timeout: 25_000 }) }); }
    catch (caught) { await api("ui", { requestId: event.requestId, error: caught instanceof Error ? caught.message : String(caught) }); }
  }
}
async function watchEvents() {
  let retry = 500;
  while (mounted && !invalidated.value) {
    const stream = new AbortController();
    try {
      const response = await fetch("/api/apps/events", { headers: { "x-pinory-app-connection": props.connection.token }, signal: AbortSignal.any([controller.signal, stream.signal]) });
      if (response.status === 410) { invalidate("应用连接已失效"); return; }
      if (!response.ok || !response.body) throw new Error("App event stream unavailable");
      await publishTools();
      const resources = await api("mcp", { method: "resources/list", params: {} });
      for (const resource of resources.resources) if (!resource.uri.startsWith("ui://")) await consume({ type: "notification", notification: { method: "notifications/resources/updated", params: { uri: resource.uri } } });
      error.value = ""; reconnecting.value = false; retry = 500;
      const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = "";
      for (;;) { const chunk = await reader.read(); if (chunk.done) throw new Error("App stream disconnected"); buffer += decoder.decode(chunk.value, { stream: true });
        const messages = buffer.split("\n\n"); buffer = messages.pop() ?? "";
        for (const message of messages) { const line = message.split("\n").find(item => item.startsWith("data: ")); if (line) void consume(JSON.parse(line.slice(6))).catch(caught => { error.value = String(caught); }); }
      }
    } catch (caught) {
      if (!mounted || controller.signal.aborted) return;
      reconnecting.value = true; error.value = caught instanceof Error ? caught.message : String(caught);
    } finally {
      stream.abort();
    }
    await new Promise<void>(resolve => { const done = () => { clearTimeout(timer); controller.signal.removeEventListener("abort", done); resolve(); }; const timer = setTimeout(done, retry); controller.signal.addEventListener("abort", done, { once: true }); });
    retry = Math.min(retry * 2, 8000);
  }
}
async function mount() {
  bridge = new AppBridge(null, { name: "Pinory", version: "0.1.0" }, { serverTools: {}, serverResources: {}, message: { text: {}, resourceLink: {} }, updateModelContext: { text: {}, structuredContent: {} } }, { hostContext: hostContext() });
  bridge.oncalltool = async (params, extra) => {
    if (params.name === "pinory.view.compose") { if (typeof params.arguments?.text !== "string") throw new Error("Invalid compose text"); emit("compose", params.arguments.text); return {content: []}; }
    if (params.name === "pinory.view.close") { emit("close"); return { content: [] }; }
    if (params.name === "pinory.agent.capture") {
      const origin = await api("agent", { capture: true, sessionId: props.sessionId || undefined, createSession: props.sessionPending === true || !props.sessionId, context: params.arguments?.context }, extra.mcpReq.signal);
      return { content: [], structuredContent: origin };
    }
    if (params.name === "pinory.agent.release" || params.name === "pinory.agent.reply") {
      if (typeof params.arguments?.originId !== "string") throw new Error("Missing Agent origin");
      const work = await api("agent", { originId: params.arguments.originId, ...(params.name === "pinory.agent.release" ? { release: true } : { text: params.arguments.text }) }, extra.mcpReq.signal);
      return { content: [], structuredContent: work };
    }
    if (["pinory.agent.read", "pinory.agent.cancel"].includes(params.name)) {
      if (typeof params.arguments?.requestId !== "string") throw new Error("Missing Agent requestId");
      const work = await api("agent", { requestId: params.arguments.requestId, cancel: params.name === "pinory.agent.cancel" }, extra.mcpReq.signal);
      return { content: [{type: "text", text: JSON.stringify(work)}], structuredContent: work };
    }
    return api("mcp", { method: "tools/call", params }, extra.mcpReq.signal);
  };
  bridge.onreadresource = (params, extra) => api("mcp", { method: "resources/read", params }, extra.mcpReq.signal);
  bridge.onlistresources = (params, extra) => api("mcp", { method: "resources/list", params }, extra.mcpReq.signal);
  bridge.onupdatemodelcontext = async (params, extra) => { const data = params.structuredContent as Record<string, unknown> | undefined; emit("dirty", Boolean(data?.dirty)); await api("ui", { context: params }, extra.mcpReq.signal); return {}; };
  bridge.onmessage = async (params, extra) => {
    const text = params.content.map(item => item.type === "text" ? item.text : item.type === "resource_link" ? item.uri : "").filter(Boolean).join("\n");

    const work = await api("agent", { text, sessionId: props.sessionId || undefined, createSession: props.sessionPending === true || !props.sessionId }, extra.mcpReq.signal); return { _meta: { "pinory/requestId": work.id, "pinory/sessionId": work.sessionId } };
  };
  bridge.onerror = caught => { error.value = caught.message; };
  bridge.setNotificationHandler("notifications/tools/list_changed", () => { void publishTools().catch(caught => { error.value = String(caught); }); });
  bridge.oninitialized = () => {
    emit("ready");
    void bridge!.sendToolInput({ arguments: {} }).catch(caught => { error.value = String(caught); });
    void watchEvents();
  };
  await bridge.connect(new PostMessageTransport(frame.value!.contentWindow!, frame.value!.contentWindow!));
  const resource = await api("mcp", { method: "resources/read", params: { uri: props.connection.definition.resourceUri } });
  const content = resource.contents.find((item: any) => item.mimeType === "text/html;profile=mcp-app" && typeof item.text === "string");
  if (!content) throw new Error("MCP App UI resource is not HTML");
  frame.value!.srcdoc = renderAppResource(content.text, new URL(props.connection.sourceUrl, location.origin).href, content._meta?.ui);
}
watch(() => [props.dark, props.active, props.navigation, props.refreshKey, props.sessionId, props.sessionPending], () => bridge?.setHostContext(hostContext()), { deep: true });
watch(() => props.unavailable, value => { if (value && !invalidated.value) invalidate("应用已停用或更新"); });
onMounted(() => { void mount().catch(caught => { error.value = caught instanceof Error ? caught.message : String(caught); }); });
onBeforeUnmount(() => { mounted = false; controller.abort(); void bridge?.teardownResource({}, { timeout: 1000 }).catch(() => {}).finally(() => bridge?.close()); });
</script>
