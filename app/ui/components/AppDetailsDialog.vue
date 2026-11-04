<template>
  <DialogFrame title="应用信息" @close="emit('close')">
    <p v-if="details.label" class="app-detail-name">{{ details.label }}</p>
    <p v-if="details.description" class="app-detail-description">{{ details.description }}</p>
    <dl class="app-detail-facts">
      <dt>版本</dt><dd>{{ details.packageVersion || '未声明' }}</dd>
      <dt>状态</dt><dd>{{ details.status || (details.error ? '操作未完成' : '运行中') }}</dd>
    </dl>
    <section v-if="hasRuntimeDetails" class="app-runtime-diagnostics">
      <h3>运行诊断</h3>
      <dl class="app-detail-facts">
        <template v-if="mcpRuntime">
          <dt>MCP 阶段</dt><dd>{{ mcpRuntime.stage || '未知' }} / {{ mcpRuntime.status || '未知' }}</dd>
          <dt v-if="mcpRuntime.elapsedMs !== undefined">MCP 耗时</dt><dd v-if="mcpRuntime.elapsedMs !== undefined">{{ duration(mcpRuntime.elapsedMs) }}</dd>
          <dt v-if="mcpRuntime.backend">执行后端</dt><dd v-if="mcpRuntime.backend">{{ mcpRuntime.backend }}</dd>
        </template>
        <template v-for="(runtime, index) in runtimes" :key="runtime.id || index">
          <template v-if="runtime.startup">
            <dt>Worker 启动{{ runtimes.length > 1 ? ' ' + (index + 1) : '' }}</dt>
            <dd>{{ runtime.startup.backend || '未知后端' }}，总计 {{ duration(runtime.startup.totalMs) }}；依赖准备 {{ duration(runtime.startup.dependencyPreparationMs) }}；进程启动 {{ duration(runtime.startup.processStartMs) }}；模块初始化 {{ duration(runtime.startup.initializationMs) }}</dd>
          </template>
        </template>
        <template v-if="workerFailure">
          <dt>Worker 状态</dt><dd>异常退出{{ workerFailure.code ? ' (' + workerFailure.code + ')' : '' }}</dd>
          <dt v-if="workerFailure.exitCode !== undefined">退出码</dt><dd v-if="workerFailure.exitCode !== undefined">{{ workerFailure.exitCode }}</dd>
          <dt v-if="workerFailure.signal">退出信号</dt><dd v-if="workerFailure.signal">{{ workerFailure.signal }}</dd>
          <dt v-if="workerFailure.message">退出原因</dt><dd v-if="workerFailure.message" class="app-detail-error">{{ workerFailure.message }}</dd>
          <dt v-if="workerFailure.pid">进程</dt><dd v-if="workerFailure.pid">{{ workerFailure.pid }}{{ workerFailure.threadId ? ' / 线程 ' + workerFailure.threadId : '' }}</dd>
        </template>
      </dl>
      <p v-if="details.detailError" class="app-detail-hint">诊断读取失败：{{ details.detailError }}</p>
    </section>
    <p v-if="details.unavailable" class="app-detail-hint">保存好内容后，可在应用菜单中选择“重新载入”来恢复连接。</p>
    <p v-else-if="details.error" class="app-detail-hint">刚才的操作没有完成，请重试。</p>
    <template #footer><button type="button" @click="emit('close')">关闭</button></template>
  </DialogFrame>
</template>
<script setup lang="ts">
import { computed } from "vue";
import DialogFrame from "./DialogFrame.vue";
const props = defineProps<{ details: Record<string, unknown> }>();
const emit = defineEmits<{ close: [] }>();
type Startup = { backend?: string; totalMs?: number; dependencyPreparationMs?: number; processStartMs?: number; initializationMs?: number };
type Runtime = { id?: string; startup?: Startup };
type WorkerFailure = { code?: string; exitCode?: number; signal?: string; message?: string; pid?: number; threadId?: number };
type McpRuntime = { stage?: string; status?: string; elapsedMs?: number; backend?: string };
function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
const runtimes = computed(() => Array.isArray(props.details.runtimes) ? props.details.runtimes.map(value => object(value) as Runtime | undefined).filter((value): value is Runtime => Boolean(value)) : []);
const workerFailure = computed(() => object(props.details.workerFailure) as WorkerFailure | undefined);
const mcpRuntime = computed(() => object(object(props.details.mcp)?.runtime) as McpRuntime | undefined);
const hasRuntimeDetails = computed(() => Boolean(workerFailure.value || mcpRuntime.value || runtimes.value.some(runtime => runtime.startup) || props.details.detailError));
function duration(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "—";
  return (value / 1000).toFixed(value < 10_000 ? 2 : 1) + " 秒";
}
</script>
<style scoped>
.app-detail-name { margin: 0 0 8px; font-size: 17px; font-weight: 600; }
.app-detail-description, .app-detail-hint { font-size: 13px; line-height: 1.7; color: var(--ui-text-muted); }
.app-detail-description { margin: 0 0 18px; }
.app-detail-facts { display: grid; grid-template-columns: auto 1fr; gap: 8px 16px; font-size: 13px; }
.app-detail-facts dt { opacity: .7; } .app-detail-facts dd { margin: 0; overflow-wrap: anywhere; }
.app-runtime-diagnostics { margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--ui-border); }
.app-runtime-diagnostics h3 { margin: 0 0 10px; font-size: 14px; font-weight: 600; }
.app-detail-error { color: var(--ui-danger, #b42318); }
</style>
