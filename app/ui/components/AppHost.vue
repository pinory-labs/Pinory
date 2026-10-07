<template>
  <section class="app-host" :class="{ dark }">
    <span v-if="error" class="app-host-error" role="status">{{ error }}</span>
    <iframe
      ref="frame"
      class="app-host-frame"
      :src="connection.sourceUrl"
      :title="connection.definition.label"
      sandbox="allow-scripts allow-forms allow-downloads"
      referrerpolicy="no-referrer"
      @load="sendInit"
    ></iframe>
  </section>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { AppConnection, AppMessage, AppSnapshot } from "../../shared/apps";

const props = defineProps<{ connection: AppConnection; projectId: string; projectPath: string; navigation?: Record<string, unknown>; dark?: boolean; active?: boolean; refreshKey?: number }>();
const emit = defineEmits<{ close: []; compose: [text: string]; changed: [snapshot: AppSnapshot]; dirty: [value: boolean]; invalidated: [message: string] }>();
const frame = ref<HTMLIFrameElement | null>(null);
const error = ref("");
const dirty = ref(false);
let eventAbort: AbortController | undefined;
const requestAbort = new AbortController();
let editRevision = 0;
let mounted = true;
let latestSnapshot = props.connection.snapshot;

class AppApiError extends Error {
  constructor(message: string, readonly status: number, readonly snapshot?: AppSnapshot) { super(message); }
}

function post(value: unknown) {
  // The sandbox intentionally omits allow-same-origin, so the App has an
  // opaque origin (`null`). Targeting the host origin would silently drop the
  // message. The source-window check below still binds replies to this frame.
  // Vue props and snapshots may be reactive proxies, which postMessage cannot
  // clone. This protocol only carries validated JSON, so unwrap it at the edge.
  frame.value?.contentWindow?.postMessage(JSON.parse(JSON.stringify(value)), "*");
}

function sendInit() {
  // The bearer connection token stays in the host. App code only receives the
  // declared App metadata and its current snapshot through the bridge.
  const { config, ...metadata } = props.connection.definition;
  post({ type: "pinory-app-init", version: 1, app: { ...metadata, config: config.effective }, httpBaseUrl: new URL("_api/", location.origin + props.connection.sourceUrl).pathname,
    project: { id: props.projectId, path: props.projectPath }, navigation: props.navigation, snapshot: latestSnapshot, theme: props.dark ? "dark" : "light", active: props.active !== false });
}

function acceptSnapshot(snapshot: AppSnapshot): boolean {
  if (!mounted || !Number.isSafeInteger(snapshot.revision) || snapshot.revision < latestSnapshot.revision) return false;
  latestSnapshot = snapshot;
  emit("changed", snapshot);
  return true;
}

watch(() => props.dark, dark => post({ type: "pinory-app-event", event: { type: "theme", theme: dark ? "dark" : "light" } }));
watch(() => props.active, active => post({ type: "pinory-app-event", event: { type: "visibility", active: active !== false } }));
watch(() => props.refreshKey, () => post({ type: "pinory-app-event", event: { type: "refresh" } }));
watch(() => props.navigation, navigation => post({ type: "pinory-app-event", event: { type: "navigation", navigation } }));

async function callApi(method: "read" | "save" | "action" | "rpc", payload: Record<string, unknown>) {
  const response = await fetch(`/api/apps/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-pinory-app-connection": props.connection.token },
    body: JSON.stringify(payload), signal: requestAbort.signal
  });
  const data = await response.json().catch(() => ({})) as { error?: string; snapshot?: AppSnapshot } & Record<string, unknown>;
  if (!mounted) throw new DOMException("App closed", "AbortError");
  if (!response.ok) {
    if (response.status === 409 && data.snapshot) acceptSnapshot(data.snapshot);
    if (response.status === 410) {
      error.value = data.error ?? "应用连接已失效";
      emit("invalidated", error.value);
    }
    throw new AppApiError(data.error ?? `HTTP ${response.status}`, response.status, data.snapshot);
  }
  if (method !== "rpc" && data.revision !== undefined && !acceptSnapshot(data as unknown as AppSnapshot)) return latestSnapshot;
  return method === "rpc" ? data.result : data;
}

function onMessage(event: MessageEvent) {
  if (event.source !== frame.value?.contentWindow || event.origin !== "null") return;
  const message = event.data as Partial<AppMessage> & { type?: string };
  if (message?.type === "pinory-app-ready") { sendInit(); return; }
  if (!message || message.type !== "pinory-app-request" || typeof message.id !== "string" || message.id.length > 128
    || (message.payload !== undefined && (!message.payload || typeof message.payload !== "object" || Array.isArray(message.payload)))) return;
  const method = message.method;
  if (method === "compose" || method === "close") {
    if (method === "compose") {
      const text = message.payload?.text;
      if (typeof text !== "string" || text.length > 100_000) return;
      emit("compose", text);
    }
    post({ type: "pinory-app-response", id: message.id, ok: true, result: {} });
    if (method === "close") emit("close");
    return;
  }
  if (method !== "read" && method !== "save" && method !== "action" && method !== "rpc" && method !== "dirty") return;
  if (method === "dirty") {
    dirty.value = Boolean(message.payload?.dirty);
    editRevision++;
    emit("dirty", dirty.value);
    post({ type: "pinory-app-response", id: message.id, ok: true, result: { dirty: dirty.value } });
    return;
  }
  const requestEditRevision = editRevision;
  void callApi(method, message.payload ?? {}).then((result) => {
    if (!mounted) return;
    const wrote = method === "save" || (method === "action"
      && props.connection.definition.actions.find(action => action.id === message.payload?.actionId)?.operation !== "read");
    if (wrote && editRevision === requestEditRevision) { dirty.value = false; emit("dirty", false); }
    error.value = "";
    post({ type: "pinory-app-response", id: message.id, ok: true, result });
  }).catch((caught) => {
    if (!mounted) return;
    post({ type: "pinory-app-response", id: message.id, ok: false, error: caught instanceof Error ? caught.message : String(caught),
      ...(caught instanceof AppApiError ? { status: caught.status, snapshot: caught.snapshot } : {}) });
  });
}

async function watchEvents() {
  eventAbort = new AbortController();
  try {
    const response = await fetch("/api/apps/events", { headers: { "x-pinory-app-connection": props.connection.token }, signal: eventAbort.signal });
    if (!response.ok || !response.body) throw new Error("应用状态通道不可用");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const next = await reader.read();
      if (next.done) throw new Error("应用状态连接已断开，请重新打开");
      buffer += decoder.decode(next.value, { stream: true });
      const chunks = buffer.split("\n\n"); buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const line = chunk.split("\n").find((item) => item.startsWith("data: "));
        if (!line) continue;
        const event = JSON.parse(line.slice(6)) as { type: string; snapshot?: AppSnapshot };
        if (event.type === "state" && event.snapshot && acceptSnapshot(event.snapshot)) {
          post({ type: "pinory-app-event", event });
        } else if (event.type === "invalidated") {
          error.value = "应用已停用或更新，请重新打开";
          post({ type: "pinory-app-invalidated", error: error.value });
          emit("invalidated", error.value);
          return;
        }
      }
    }
  } catch (caught) {
    if (mounted && (caught as Error).name !== "AbortError") {
      error.value = caught instanceof Error ? caught.message : String(caught);
      emit("invalidated", error.value);
    }
  }
}

onMounted(() => { window.addEventListener("message", onMessage); void watchEvents(); });
onBeforeUnmount(() => { mounted = false; window.removeEventListener("message", onMessage); eventAbort?.abort(); requestAbort.abort(); });
</script>
