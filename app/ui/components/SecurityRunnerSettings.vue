<template>
  <details class="runner-setup">
    <summary>配置隔离环境 <span v-if="status">{{ status.backend && status.backend !== 'container' ? '已找到系统隔离程序' : status.runtimeAvailable ? '已找到容器程序' : '尚未找到容器程序' }}</span></summary>
    <div class="runner-setup-body">
      <p>这里的环境供本机所有项目使用。</p>
      <ol>
        <li>安装并启动 <a href="https://www.docker.com/products/docker-desktop/" target="_blank" rel="noopener noreferrer">Docker Desktop</a>（Windows、macOS）或 Docker Engine（Linux）。也可以使用 Podman。Windows 请选择 Linux 容器。</li>
        <li>在 Pinory 安装目录打开终端，运行下面的命令。只需构建一次；依赖更新后重新构建。</li>
      </ol>
      <div class="runner-command"><code>{{ buildCommand }}</code><button type="button" @click="void copyCommand()">{{ copied ? '已复制' : '复制命令' }}</button></div>
      <small v-if="status?.buildDirectory">安装目录：{{ status.buildDirectory }}</small>
      <label class="field-line wide-field">容器程序
        <select v-model="runtime" :disabled="busy || status?.effective.overridden.runtime"><option value="auto">自动选择</option><option value="docker">Docker</option><option value="podman">Podman</option></select>
      </label>
      <label class="field-line wide-field">镜像名称
        <input v-model="image" placeholder="pinory-security-runner:local" :disabled="busy || status?.effective.overridden.image" />
      </label>
      <small v-if="status?.effective.overridden.runtime || status?.effective.overridden.image">部署环境变量已指定部分配置；这些项目需要在启动环境中修改。</small>
      <button type="button" class="primary" :disabled="busy || !status" @click="void saveAndCheck()">{{ busy ? '检测中…' : '保存环境并检测' }}</button>
      <p v-if="message" class="runner-result" :class="{ error: failed }" role="status">{{ message }}</p>
      <small v-if="status?.platform === 'linux'">Linux 也可安装 bubblewrap（bwrap），在没有容器时使用系统隔离。</small>
      <small v-if="status?.platform === 'darwin'">macOS 也可使用系统 sandbox-exec；执行时仍会检查是否可用。</small>
    </div>
  </details>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
defineProps<{ executionProfile: string }>();
type Status = { config: { runtime: "auto" | "docker" | "podman"; image: string }; effective: { runtime: string; image: string; overridden: { runtime: boolean; image: boolean } }; runtimeAvailable: boolean; backend?: string; platform: string; buildDirectory: string };
const status = ref<Status | null>(null), runtime = ref<"auto" | "docker" | "podman">("auto"), image = ref("pinory-security-runner:local");
const busy = ref(false), message = ref(""), failed = ref(false), copied = ref(false);
const controller = new AbortController();
const buildCommand = computed(() => `${runtime.value === 'podman' ? 'podman' : 'docker'} build -f docker/security-runner.Dockerfile -t pinory-security-runner:local .`);
let copyTimer: ReturnType<typeof setTimeout>;
function apply(value: Status) {
  if (!value.config || !value.effective) throw new Error("环境配置功能已更新，请正常重启 Pinory 后再使用。");
  status.value = value;
  runtime.value = (value.effective.overridden.runtime ? value.effective.runtime : value.config.runtime) as typeof runtime.value;
  image.value = (value.effective.overridden.image ? value.effective.image : value.config.image) || "pinory-security-runner:local";
}
async function json(url: string, options?: RequestInit) {
  const response = await fetch(url, { ...options, signal: controller.signal });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "无法连接环境配置服务");
  return data;
}
async function saveAndCheck() {
  busy.value = true; message.value = "正在检测容器引擎和镜像…"; failed.value = false;
  try {
    apply(await json("/api/security/runner-config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ runtime: status.value?.effective.overridden.runtime ? status.value.config.runtime : runtime.value, image: status.value?.effective.overridden.image ? status.value.config.image : image.value }) }));
    const result = await json("/api/security/runner-check", { method: "POST" }) as { ready: boolean; message: string };
    message.value = result.message; failed.value = !result.ready;
  } catch (error) { if (!controller.signal.aborted) { message.value = error instanceof Error ? error.message : String(error); failed.value = true; } }
  finally { busy.value = false; }
}
async function copyCommand() {
  try { await navigator.clipboard.writeText(buildCommand.value); copied.value = true; clearTimeout(copyTimer); copyTimer = setTimeout(() => { copied.value = false; }, 2000); }
  catch { message.value = "请选中上面的命令复制。"; }
}
onMounted(async () => { try { apply(await json("/api/security/runner-status")); } catch (error) { if (!controller.signal.aborted) { message.value = error instanceof Error ? error.message : String(error); failed.value = true; } } });
onBeforeUnmount(() => { controller.abort(); clearTimeout(copyTimer); });
</script>
<style scoped>
.runner-setup { margin-top: 12px; border: 1px solid color-mix(in srgb, currentColor 16%, transparent); border-radius: 8px; padding: 10px 12px; }
summary { cursor: pointer; font-size: 13px; } summary span { margin-left: 8px; color: #7b8492; font-size: 12px; }
.runner-setup-body { display: grid; gap: 12px; padding-top: 12px; font-size: 13px; min-width: 0; }
p, ol { margin: 0; } ol { padding-left: 20px; } li + li { margin-top: 8px; }
.runner-command { display: flex; align-items: center; gap: 8px; padding: 10px; border-radius: 6px; background: color-mix(in srgb, currentColor 5%, transparent); }
code { overflow-wrap: anywhere; flex: 1; min-width: 0; font-size: 12px; } button { justify-self: start; cursor: pointer; } small { overflow-wrap: anywhere; color: #7b8492; } a { color: #5184d8; }.error { color: #c63d35; }
</style>
