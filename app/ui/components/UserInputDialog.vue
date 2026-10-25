<template>
  <Teleport to="body">
    <CollaborationCenter v-if="pending?.collaboration && enabled && !blocked" :key="pending.id" selector-only :project-id="pending.projectId" :session-id="pending.sessionId??''" view="select" :selection="pending.collaboration" @selection="selection=>{if(selection){values.selection=JSON.stringify(selection);void submit(true)}}" @view="value=>{if(!value&&!busy)void submit(false)}" />
    <DialogFrame v-else-if="pending && enabled && !blocked" :key="pending.id" :title="pending.title" :subtitle="pending.extensionId" panel-class="user-input-dialog" @close="submit(false)">
      <form id="extension-user-input" autocomplete="off" @submit.prevent="submit(true)">
        <p v-if="pending.message">{{ pending.message }}</p>
        <p class="input-hint">当前操作正在等待你填写。输入内容仅交给发起请求的扩展，不会作为聊天消息发送。</p>
        <label v-for="field in pending.fields" :key="field.id">
          {{ field.label }}
          <input v-model="values[field.id]" :type="field.type || 'text'" :required="field.required" :maxlength="field.maxLength" :disabled="busy" autocomplete="off" autocapitalize="off" :spellcheck="false" />
        </label>
        <p v-if="error" role="alert">{{ error }}</p>
      </form>
      <template #footer>
        <button type="button" :disabled="busy" @click="submit(false)">取消</button>
        <button type="submit" form="extension-user-input" class="primary" :disabled="busy">{{ busy ? '提交中…' : '继续' }}</button>
      </template>
    </DialogFrame>
  </Teleport>
</template>
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import DialogFrame from "./DialogFrame.vue";
import CollaborationCenter from "./CollaborationCenter.vue";
import type { PendingUserInput } from "../../shared/user-input";
const props = defineProps<{ projectId: string; enabled: boolean; blocked?: boolean }>();
const pending = ref<PendingUserInput | null>(null), values = ref<Record<string, string>>(Object.create(null)), busy = ref(false), error = ref("");
let timer: ReturnType<typeof setTimeout> | undefined, revision = 0, stopped = false, controller: AbortController | undefined;
function clear() { revision++; controller?.abort(); pending.value = null; values.value = {}; error.value = ""; }
watch(() => [props.projectId, props.enabled], clear, { flush: "sync" });
watch(() => [pending.value?.id, props.blocked], async () => {
  if (!pending.value || props.blocked) return;
  await nextTick();
  document.querySelector<HTMLInputElement>("#extension-user-input input")?.focus();
});
function schedule() { if (!stopped) timer = setTimeout(poll, 1000); }
async function poll() {
  if (!props.enabled || !props.projectId || document.visibilityState !== "visible" || busy.value) { schedule(); return; }
  const projectId = props.projectId, version = revision;
  controller = new AbortController();
  try {
    const response = await fetch(`/api/interactions/pending?projectId=${encodeURIComponent(projectId)}`, { cache: "no-store", signal: controller.signal });
    if (!response.ok) { if (response.status === 401) clear(); return; }
    const payload = await response.json() as { requests: PendingUserInput[] };
    if (stopped || version !== revision) return;
    const next = payload.requests.find(item => item.id === pending.value?.id) ?? payload.requests[0] ?? null;
    if (next?.id !== pending.value?.id) { values.value = {}; error.value = ""; }
    pending.value = next;
  } catch { /* Retry without retaining input in error messages. */ }
  finally { controller = undefined; schedule(); }
}
async function submit(accepted: boolean) {
  const request = pending.value;
  if (!request || busy.value) return;
  busy.value = true; error.value = "";
  const version = ++revision;
  try {
    const body = JSON.stringify({ projectId: request.projectId, ...(accepted ? { values: values.value } : {}) });
    values.value = {};
    const response = await fetch(`/api/interactions/pending/${encodeURIComponent(request.id)}/${accepted ? 'submit' : 'cancel'}`, { method: "POST", headers: { "Content-Type": "application/json" }, body, cache: "no-store" });
    if (version !== revision) return;
    if (response.ok || [401, 404, 410].includes(response.status)) clear();
    else error.value = "提交失败，请重新输入。";
  } catch { if (version === revision) error.value = "暂时无法连接服务器，请重试。"; }
  finally { busy.value = false; }
}
onMounted(poll);
onBeforeUnmount(() => { stopped = true; clearTimeout(timer); clear(); });
</script>
<style scoped>
label { display: grid; gap: 6px; margin-block: 14px; }
input { box-sizing: border-box; width: 100%; padding: 10px; border: 1px solid var(--border-color, #94a3b855); border-radius: 8px; background: var(--input-bg, transparent); color: inherit; font: inherit; }
.input-hint { opacity: .65; font-size: 13px; line-height: 1.6; }
</style>
