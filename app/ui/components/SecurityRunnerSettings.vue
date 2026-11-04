<template>
  <details class="runner-setup">
    <summary>配置隔离环境 <span v-if="status">{{ activeAdapter ? '已找到：' + activeAdapter.label : '需要准备' }}</span></summary>
    <div class="runner-setup-body">
      <p>这里为本机所有项目准备隔离环境。项目模式请在上方选择；审批规则单独生效。</p>
      <p v-if="executionMode === 'host-unrestricted'">当前项目使用本机完整访问，不需要隔离环境。</p>
      <p v-if="status?.platform === 'win32'">Windows 使用 WSL 2 运行隔离环境。启用 WSL 2 后，Pinory 负责准备引擎、镜像和 runtime，并检查隔离效果。首次启用 systemd 可能重启所选 WSL 发行版。</p>
      <p v-else>选择已安装的隔离后端；容器后端需先安装 Docker Engine 或 Podman，Pinory 会构建所需镜像。</p>
      <label class="field-line wide-field">隔离后端
        <select v-model="backend" :disabled="busy"><option value="auto">自动选择（推荐）</option><option v-for="adapter in choices" :key="adapter.backend" :value="adapter.backend">{{ adapter.label }}</option></select>
      </label>
      <p v-if="selectedAdapter">{{ selectedAdapter.setup }}</p>
      <template v-if="showContainerSetup">
        <label v-if="status?.platform === 'win32'" class="field-line wide-field">WSL 发行版
          <select v-model="wslDistribution" :disabled="busy"><option value="">自动选择</option><option v-for="name in status.wslDistributions" :key="name" :value="name">{{ name }}</option></select>
        </label>
        <p>同一项目的任务复用一个环境。Pinory 退出或切换该项目的运行模式时会停止并保留；再次使用直接启动。删除项目或修改固定隔离配置时才移除容器。</p>
        <details>
          <summary>高级设置</summary>
          <div class="runner-setup-body">
            <label v-if="status?.platform !== 'win32'" class="field-line wide-field">容器程序<select v-model="runtime" :disabled="busy || status?.effective.overridden.runtime"><option value="auto">自动选择</option><option value="docker">Docker</option><option value="podman">Podman</option></select></label>
            <label class="field-line wide-field">镜像名称<input v-model="image" placeholder="pinory-security-runner:supervisor-v4" :disabled="busy || status?.effective.overridden.image" /></label>
            <label class="field-line wide-field">容器网络<input v-model="network" placeholder="bridge" :disabled="busy || status?.effective.overridden.network" /></label>
            <small>默认 bridge 为每个项目环境建立带内置 DNS 的独立桥接网络，随环境回收；自定义网络按管理员配置使用。禁止联网的任务始终使用禁网环境。</small>
            <label class="field-line wide-field">DNS 服务器<input v-model="dnsInput" placeholder="留空使用引擎默认值，或用逗号分隔 IP" :disabled="busy || status?.effective.overridden.dnsServers" /></label>
            <label class="field-line wide-field">网络连通测试地址<input v-model="probeTarget" placeholder="可选，例如 database.example:1433" :disabled="busy || status?.effective.overridden.probeTarget" /></label>
            <small>填写后额外检查沙箱中的 DNS 和 TCP 连接。不填写仍会检查文件隔离和禁网效果。</small>
            <small v-if="status?.buildDirectory">安装目录：{{ status.buildDirectory }}</small>
          </div>
        </details>
      </template>
      <p v-if="!message && status?.reason" class="runner-result error" role="status">{{ status.reason }}</p>
      <p v-if="!message && status?.preparation" class="runner-result" :class="{ error: status.preparation.state === 'failed' }" role="status">{{ status.preparation.message }}</p>
      <button type="button" class="primary" :disabled="busy || !status" @click="void saveAndCheck()">{{ busy ? '正在准备并检测…' : '保存、准备并检测' }}</button>
      <p v-if="message" class="runner-result" :class="{ error: failed }" role="status">{{ message }}</p>
    </div>
  </details>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import type { RunnerConfig } from "../../core/security/runner-config.ts";
import type { ExecutionMode } from "../../shared/execution-mode.ts";
defineProps<{ executionMode: ExecutionMode }>();
type Adapter = { backend: string; label: string; selectable: boolean; platforms: string[]; setup: string; available: boolean; reason?: string };
type Status = { config: RunnerConfig; effective: RunnerConfig & { overridden: { runtime: boolean; image: boolean; network: boolean; dnsServers: boolean; probeTarget: boolean } }; backend?: string; reason?: string; preparation?: { state: string; message: string }; backends: Adapter[]; platform: string; buildDirectory: string; wslDistributions: string[] };
const status = ref<Status | null>(null), runtime = ref<RunnerConfig["runtime"]>("auto"), image = ref("pinory-security-runner:supervisor-v4");
const busy = ref(false), message = ref(""), failed = ref(false), backend = ref("auto");
const network = ref("bridge"), dnsInput = ref(""), probeTarget = ref(""), wslDistribution = ref("");
const choices = computed(() => status.value?.backends.filter(adapter => adapter.selectable && adapter.platforms.includes(status.value!.platform)) ?? []);
const activeAdapter = computed(() => choices.value.find(adapter => adapter.backend === status.value?.backend));
const selectedAdapter = computed(() => backend.value === "auto" ? activeAdapter.value : choices.value.find(adapter => adapter.backend === backend.value));
const showContainerSetup = computed(() => backend.value === "container" || backend.value === "auto" && (!activeAdapter.value || activeAdapter.value.backend === "container"));
const controller = new AbortController();
let statusPoll: ReturnType<typeof setInterval> | undefined;
function apply(value: Status) {
  status.value = value;
  backend.value = value.config.backend ?? "auto";
  runtime.value = value.effective.runtime;
  image.value = value.effective.image || "pinory-security-runner:supervisor-v4";
  network.value = value.effective.network;
  dnsInput.value = value.effective.dnsServers.join(", ");
  probeTarget.value = value.effective.probeTarget;
  wslDistribution.value = value.config.wslDistribution ?? "";
}
async function json(url: string, options?: RequestInit) {
  const response = await fetch(url, { ...options, signal: controller.signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "无法连接环境配置服务");
  return data;
}
async function saveAndCheck() {
  busy.value = true; message.value = "正在准备环境并检查文件、网络隔离。首次安装或构建镜像可能需要数分钟…"; failed.value = false;
  statusPoll = setInterval(async () => {
    if (!busy.value) return;
    try { apply(await json("/api/security/runner-status")); } catch { /* final request reports errors */ }
  }, 1000);
  try {
    const previous = status.value!;
    apply(await json("/api/security/runner-config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ backend: backend.value,
      runtime: previous.platform === "win32" ? "docker" : previous.effective.overridden.runtime ? previous.config.runtime : runtime.value,
      image: previous.effective.overridden.image ? previous.config.image : image.value,
      network: previous.effective.overridden.network ? previous.config.network : network.value,
      dnsServers: previous.effective.overridden.dnsServers ? previous.config.dnsServers : dnsInput.value.split(/[\s,]+/).filter(Boolean),
      probeTarget: previous.effective.overridden.probeTarget ? previous.config.probeTarget : probeTarget.value,
      wslDistribution: wslDistribution.value }) }));
    const result = await json("/api/security/runner-check", { method: "POST" }) as { ready: boolean; message: string };
    message.value = result.message; failed.value = !result.ready;
    const latest = await json("/api/security/runner-status");
    apply(latest);
  } catch (error) { if (!controller.signal.aborted) { message.value = error instanceof Error ? error.message : String(error); failed.value = true; } }
  finally { busy.value = false; if (statusPoll) { clearInterval(statusPoll); statusPoll = undefined; } }
}
onMounted(async () => { try { apply(await json("/api/security/runner-status")); } catch (error) { if (!controller.signal.aborted) { message.value = error instanceof Error ? error.message : String(error); failed.value = true; } } });
onBeforeUnmount(() => { controller.abort(); if (statusPoll) clearInterval(statusPoll); });
</script>
<style scoped>
.runner-setup { margin-top: 12px; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 8px; padding: 10px 12px; }
summary { cursor: pointer; font-size: 13px; } summary span { margin-left: 8px; color: #7b8492; font-size: 12px; }
.runner-setup-body { display: grid; gap: 12px; padding-top: 12px; font-size: 13px; min-width: 0; }
p { margin: 0; } button { justify-self: start; cursor: pointer; } small { overflow-wrap: anywhere; color: #7b8492; }.error { color: #c63d35; }
</style>
