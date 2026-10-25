<template>
  <Teleport to="body">
    <div class="secret-approval-backdrop" :class="{ dark }" @keydown="handleKeydown">
      <form ref="dialog" class="secret-approval-dialog" role="dialog" aria-modal="true" aria-labelledby="secret-approval-title" aria-describedby="secret-approval-scope" @submit.prevent="approve">
        <h2 id="secret-approval-title">{{ unlockRequest ? '解锁凭据保险库' : '使用凭据' }}</h2>
        <p v-if="unlockRequest"><strong>{{ pluginLabel }}</strong> 正在等待 <strong>{{ unlockRequest.label || `${unlockRequest.provider} 凭据保险库` }}</strong> 解锁。</p>
        <p v-else-if="useRequest"><strong>{{ pluginLabel }}</strong> 请求使用 <strong>{{ status.label || `${useRequest.secretRef.provider} 凭据` }}</strong>。</p>
        <dl v-if="useRequest">
          <template v-if="useRequest.origin"><dt>目标网站</dt><dd>{{ useRequest.origin }}</dd></template>
          <dt>操作</dt><dd>{{ useRequest.action === 'browser_type' ? '浏览器输入' : useRequest.action }}</dd>
          <dt>允许字段</dt><dd>{{ useRequest.approvalFields.includes('username') && useRequest.approvalFields.includes('secret') ? '账号和秘密值' : useRequest.field === 'username' ? '账号' : '秘密值' }}</dd>
        </dl>
        <p v-if="unlockRequest" id="secret-approval-scope" class="secret-approval-hint">解锁后自动继续当前操作。主密码不会发送给 Agent；解锁不会新增任何权限授权。</p>
        <p v-else id="secret-approval-scope" class="secret-approval-hint">{{ useRequest?.permissionSource ? '记住当前项目的凭据使用权限，可在权限页或应用设置中修改。' : scope === 'once' ? '仅允许本次凭据请求。' : '记住此来源的凭据使用权限，换凭据、网站或操作无需再次审批。' }} 凭据库解锁、运行身份和声明范围仍生效。</p>
        <label v-if="status.requiresUnlock" class="secret-approval-password">
          保险库主密码
          <input ref="passwordInput" v-model="password" type="password" autocomplete="off" required :disabled="busy" />
          <span class="secret-approval-hint">{{ unlockRequest ? '仅解锁所需保险库，无需前往设置页。' : '输入后直接解锁并授权，无需前往凭据设置页。' }}</span>
        </label>
        <p v-if="error" role="alert" class="secret-approval-error">{{ error }}</p>
        <div class="secret-approval-actions">
          <select v-if="useRequest&&!useRequest.permissionSource" v-model="scope" aria-label="凭据授权范围" :disabled="busy">
            <option value="once">仅这一次</option>
            <option v-if="useRequest.taskId" value="task">这个任务记住</option>
            <option value="project">这个项目记住</option>
          </select>
          <button ref="denyButton" type="button" :disabled="busy" @click="emit('deny')">{{ unlockRequest ? '取消' : useRequest?.permissionSource ? '不允许' : '拒绝' }}</button>
          <button type="submit" :disabled="busy" class="primary">{{ busy ? '处理中…' : unlockRequest ? '解锁并继续' : status.requiresUnlock ? '解锁并允许' : '允许' }}</button>
        </div>
      </form>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import type { PendingSecretRequest, SecretApprovalStatus } from "../app/secret-approval";

const props = defineProps<{ request: PendingSecretRequest; status: SecretApprovalStatus; pluginLabel: string; busy: boolean; error: string; dark: boolean }>();
const emit = defineEmits<{ approve: [password: string, scope: 'once' | 'task' | 'project']; deny: [] }>();
const unlockRequest = computed(() => props.request.kind === 'unlock' ? props.request : null);
const useRequest = computed(() => props.request.kind === 'use' ? props.request : null);
const password = ref("");
const scope = ref<'once' | 'task' | 'project'>('once');
const dialog = ref<HTMLFormElement | null>(null);
const passwordInput = ref<HTMLInputElement | null>(null);
const denyButton = ref<HTMLButtonElement | null>(null);
const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;

function approve() {
  if (props.busy) return;
  const value = password.value;
  password.value = "";
  emit("approve", value, scope.value);
}

function focusInitial() { (passwordInput.value ?? denyButton.value)?.focus(); }
function handleKeydown(event: KeyboardEvent) {
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (!props.busy) emit("deny");
  }
  if (event.key !== "Tab") return;
  const elements = Array.from(dialog.value?.querySelectorAll<HTMLElement>("input:not(:disabled), select:not(:disabled), button:not(:disabled)") ?? []);
  const first = elements[0];
  const last = elements.at(-1);
  if (!first) { event.preventDefault(); return; }
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}
watch(() => props.request.id, async () => { password.value = ""; scope.value = 'once'; await nextTick(); focusInitial(); });
watch(() => props.busy, async (busy) => { if (!busy && props.error) { await nextTick(); focusInitial(); } });
onMounted(focusInitial);
onBeforeUnmount(() => { password.value = ""; previousFocus?.focus(); });
</script>

<style scoped>
.secret-approval-backdrop { position: fixed; inset: 0; z-index: 1200; display: grid; place-items: center; padding: 20px; background: #0007; color: #20232a; }
.secret-approval-dialog { width: min(460px, 100%); max-height: 90dvh; overflow: auto; padding: 24px; border-radius: 14px; background: #fff; box-shadow: 0 16px 60px #0004; }
.dark .secret-approval-dialog { background: #252830; color: #edeef2; }
h2 { margin: 0 0 16px; font-size: 20px; }
p { line-height: 1.6; overflow-wrap: anywhere; }
dl { display: grid; grid-template-columns: 76px 1fr; gap: 10px; padding: 14px; border-radius: 8px; background: #8881; font-size: 14px; }
dt { opacity: .65; } dd { margin: 0; overflow-wrap: anywhere; }
.secret-approval-hint { font-size: 13px; opacity: .75; line-height: 1.6; }
.secret-approval-password { display: grid; gap: 8px; font-size: 14px; }
input { box-sizing: border-box; width: 100%; padding: 10px; border: 1px solid #8886; border-radius: 6px; background: transparent; color: inherit; }
.secret-approval-error { color: #d34949; font-size: 14px; }
.secret-approval-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }
select { min-width: 0; flex: 1; border: 1px solid #8886; border-radius: 6px; background: transparent; color: inherit; font: inherit; }
button { padding: 9px 16px; border: 1px solid #8886; border-radius: 6px; background: transparent; color: inherit; cursor: pointer; }
button.primary { background: #4263eb; border-color: #4263eb; color: #fff; }
button:disabled { opacity: .5; cursor: default; }
input:focus-visible, select:focus-visible, button:focus-visible { outline: 2px solid #4263eb; outline-offset: 2px; }
@media (max-width: 420px) {
  .secret-approval-backdrop { padding: 12px; }
  .secret-approval-dialog { padding: 16px; }
  .secret-approval-actions { gap: 6px; }
  button { padding: 9px 10px; white-space: nowrap; }
}
</style>
