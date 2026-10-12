<template>
  <main class="task-app" :class="{ dark }">
    <header class="task-toolbar">
      <strong>任务</strong>
      <span class="task-toolbar-actions">
        <span v-if="planSaveStatus" role="status">{{ planSaveStatus }}</span>
        <button type="button" :disabled="isLoadingPlan || isSavingPlan || !!taskMutationId" @click="void loadTasksConfig({ silent: true })">刷新</button>
        <button v-if="!isUserTaskPanel" class="primary" type="button" :disabled="isSavingPlan || !tasksConfig" @click="void saveTasksConfig()">{{ isSavingPlan ? '保存中' : '保存设置' }}</button>
      </span>
    </header>
    <p v-if="planError" class="task-error" role="alert">{{ planError }}</p>
    <div class="task-layout">
                <aside class="manager-list task-manager-list">
                  <div class="task-nav-main">
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'custom' }" type="button" @click="selectedPlanTaskId = 'custom'">
                      <strong>待办事项</strong>
                      <span>{{ openUserTasks.length }} 条</span>
                    </button>
                    <button class="manager-list-item task-filter-item" :class="{ active: selectedPlanTaskId === 'open' }" type="button" @click="selectedPlanTaskId = 'open'">
                      <strong>未完成任务</strong>
                      <span>{{ openTaskItems.length }} 条</span>
                    </button>
                    <button class="manager-list-item task-filter-item" :class="{ active: selectedPlanTaskId === 'recurring' }" type="button" @click="selectedPlanTaskId = 'recurring'">
                      <strong>周期任务</strong>
                      <span>{{ recurringUserTasks.length }} 条</span>
                    </button>
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'completed' }" type="button" @click="selectedPlanTaskId = 'completed'">
                      <strong>已完成事项</strong>
                      <span>{{ completedUserTasks.length }} 条</span>
                    </button>
                  </div>
                  <div class="task-nav-system">
                    <span class="manager-group-label">系统任务</span>
                    <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'heartbeat' }" type="button" @click="selectedPlanTaskId = 'heartbeat'">
                      <strong>心跳</strong>
                      <span>{{ taskStatusLabel(heartbeatTask) }}</span>
                    </button>
                   <button class="manager-list-item" :class="{ active: selectedPlanTaskId === 'dream' }" type="button" @click="selectedPlanTaskId = 'dream'">
                     <strong>梦境</strong>
                     <span>{{ taskStatusLabel(dreamTask) }}</span>
                   </button>

                  </div>
                </aside>

      <section class="manager-detail settings-detail">
                  <div v-if="isLoadingPlan && !tasksConfig" class="manager-empty detail">正在加载任务...</div>
                  <div v-else-if="!tasksConfig" class="manager-empty detail">无法加载任务，请点击刷新重试。</div>
                  <template v-else>
                    <template v-if="selectedPlanTaskId === 'heartbeat'">
                      <div class="settings-section">
                        <div class="settings-section-head">
                          <strong>心跳</strong>
                          <span>{{ taskScheduleLabel(heartbeatTask) }}</span>
                        </div>
                        <label class="check-line compact-check">
                          <input v-model="planForm.heartbeat.enabled" type="checkbox" />
                          <span>启用心跳巡检</span>
                        </label>
                        <div class="settings-grid">
                          <div class="list-row"><strong>状态</strong><span>{{ taskStatusLabel(heartbeatTask) }}</span></div>
                          <div class="list-row"><strong>上次运行</strong><span>{{ heartbeatTask?.lastRunAt ? heartbeatTask.lastRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>下次运行</strong><span>{{ heartbeatTask?.nextRunAt ? heartbeatTask.nextRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>失败次数</strong><span>{{ heartbeatTask?.failureCount ?? 0 }}</span></div>
                        </div>
                        <div class="settings-grid compact-fields">
                          <label class="field-line">
                            周期（分钟）
                            <input :value="planMinutes('heartbeat', 'intervalMs')" type="number" min="1" step="1" @input="setPlanMinutes('heartbeat', 'intervalMs', $event)" />
                          </label>
                          <label class="field-line">
                            首次延迟（分钟）
                            <input :value="planMinutes('heartbeat', 'firstDelayMs')" type="number" min="0" step="1" @input="setPlanMinutes('heartbeat', 'firstDelayMs', $event)" />
                          </label>
                          <label class="field-line">
                            失败提醒阈值
                            <input v-model.number="planForm.heartbeat.maxFailures" type="number" min="0" max="100" step="1" />
                          </label>
                        </div>
                        <label class="field-line wide-field">
                          心跳巡检说明
                          <textarea v-model="planForm.heartbeat.prompt" class="plan-prompt-textarea" rows="8"></textarea>
                        </label>
                        <p class="settings-note">心跳只做轻量巡检和提醒；提示词覆盖在这里编辑并保存。</p>
                        <TaskConditionsEditor v-model="planForm.heartbeat.conditions" />
                        <div v-if="planRunsForTask('heartbeat').length > 0" class="plan-run-list compact-list">
                          <div v-for="run in planRunsForTask('heartbeat').slice(0, 5)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                            <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                            <strong>{{ runTimeLabel(run) }}</strong>
                            <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                            <p>{{ runMessagePreview(run) || '无输出' }}</p>
                          </div>
                        </div>
                        <p v-if="heartbeatTask?.lastError" class="settings-note error">{{ heartbeatTask.lastError }}</p>
                      </div>
                    </template>

                    <template v-else-if="selectedPlanTaskId === 'dream'">
                      <div class="settings-section">
                        <div class="settings-section-head">
                          <strong>梦境</strong>
                          <span>{{ taskScheduleLabel(dreamTask) }}</span>
                        </div>
                        <label class="check-line compact-check">
                          <input v-model="planForm.dream.enabled" type="checkbox" />
                          <span>启用梦境任务</span>
                        </label>
                        <div class="settings-grid">
                          <div class="list-row"><strong>状态</strong><span>{{ taskStatusLabel(dreamTask) }}</span></div>
                          <div class="list-row"><strong>上次运行</strong><span>{{ dreamTask?.lastRunAt ? dreamTask.lastRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>下次运行</strong><span>{{ dreamTask?.nextRunAt ? dreamTask.nextRunAt : '暂无' }}</span></div>
                          <div class="list-row"><strong>失败次数</strong><span>{{ dreamTask?.failureCount ?? 0 }}</span></div>
                        </div>
                        <div class="settings-grid compact-fields">
                          <label class="field-line">
                            周期（分钟）
                            <input :value="planMinutes('dream', 'intervalMs')" type="number" min="1" step="1" @input="setPlanMinutes('dream', 'intervalMs', $event)" />
                          </label>
                          <label class="field-line">
                            首次延迟（分钟）
                            <input :value="planMinutes('dream', 'firstDelayMs')" type="number" min="0" step="1" @input="setPlanMinutes('dream', 'firstDelayMs', $event)" />
                          </label>
                          <label class="field-line">
                            失败提醒阈值
                            <input v-model.number="planForm.dream.maxFailures" type="number" min="0" max="100" step="1" />
                          </label>
                        </div>
                        <div class="plan-mode-row">
                          <label class="check-line compact-check">
                            <input v-model="planForm.dream.govern" type="checkbox" />
                            <span>整理记忆</span>
                          </label>
                          <label class="check-line compact-check">
                            <input v-model="planForm.dream.discover" type="checkbox" />
                            <span>挖掘信息</span>
                          </label>
                        </div>
                        <div class="plan-advanced-prompt">
                          <div class="plan-advanced-prompt-head">
                            <span>
                              <strong>梦境提示词</strong>
                              <em>影响长期记忆写入、合并和删除，默认使用内置稳定提示词。</em>
                            </span>
                            <span class="plan-advanced-prompt-actions">
                              <button type="button" @click="isDreamPromptEditorOpen = !isDreamPromptEditorOpen">
                                {{ isDreamPromptEditorOpen ? '收起' : '高级编辑' }}
                              </button>
                              <button type="button" :disabled="isSavingPlan" @click="void resetDreamPrompt()">恢复默认</button>
                            </span>
                          </div>
                          <label v-if="isDreamPromptEditorOpen" class="field-line wide-field">
                            <textarea v-model="planForm.dream.prompt" class="plan-prompt-textarea" rows="10"></textarea>
                          </label>
                        </div>
                            <p class="settings-note">不编辑提示词则使用内置默认。</p>
                        <TaskConditionsEditor v-model="planForm.dream.conditions" />
                        <div v-if="planRunsForTask('dream').length > 0" class="plan-run-list compact-list">
                          <div v-for="run in planRunsForTask('dream').slice(0, 5)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                            <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                            <strong>{{ runTimeLabel(run) }}</strong>
                            <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                            <p>{{ runMessagePreview(run) || '无输出' }}</p>
                          </div>
                        </div>
                        <p v-if="dreamTask?.lastError" class="settings-note error">{{ dreamTask.lastError }}</p>
                      </div>
                    </template>

                    <template v-else>
                      <div class="settings-section task-board-section" :class="{ 'with-entry': selectedPlanTaskId === 'custom' || isTaskDraftVisible }">
                        <div class="settings-section-head">
                          <strong>{{ selectedUserTaskPanelTitle }}</strong>
                          <span>{{ selectedUserTaskPanelCount }} 条</span>
                        </div>
                        <div v-if="visibleUserTasks.length === 0" class="manager-empty detail">暂无任务。</div>
                        <div v-else class="settings-resource-list task-list">
                          <div v-for="task in visibleUserTasks" :data-task-id="task.id" :key="task.id" class="task-note-row" :class="{ completed: task.completed, running: hasActiveTaskRun(task) }">
                            <div class="task-note-head">
                              <form v-if="editingTaskId === task.id" class="task-title-edit" @submit.prevent="void saveTaskTitleEdit(task)">
                                <input v-model="taskTitleDraft" type="text" />
                                <button class="primary" type="submit" :disabled="taskMutationId === task.id || !taskTitleDraft.trim()">保存</button>
                                <button type="button" @click="cancelTaskTitleEdit()">取消</button>
                              </form>
                              <div v-else class="task-note-main">
                                <strong>
                                  <span class="task-note-title-text">{{ task.title || task.id }}</span>
                                  <button class="task-inline-icon" type="button" title="修改内容" aria-label="修改内容" :disabled="taskMutationId === task.id" @click="startTaskTitleEdit(task)">
                                    <svg viewBox="0 0 24 24" aria-hidden="true">
                                      <path d="M12 20h9"></path>
                                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
                                    </svg>
                                  </button>
                                </strong>
                              </div>
                              <label class="task-complete-check" :title="task.completed ? '取消完成' : '标记完成'">
                                <input type="checkbox" :checked="task.completed" :disabled="taskMutationId === task.id" @change="void setUserTaskCompletedFromEvent(task, $event)" />
                                <span>{{ task.completed ? '已完成' : '完成' }}</span>
                              </label>
                            </div>
                            <div class="task-note-meta">
                              <span class="task-note-info">
                                <em>{{ taskTimelineLabel(task) }}</em>
                                <span class="task-note-badges">
                                  <small v-for="label in taskBadgeLabels(task)" :key="label" :class="taskBadgeClass(label)">{{ label }}</small>
                                </span>
                              </span>
                              <span class="task-note-actions" :class="{ confirming: deletingTaskId === task.id }">
                                <template v-if="deletingTaskId === task.id">
                                  <small class="task-delete-text">确认删除？</small>
                                  <button class="danger" type="button" :disabled="taskMutationId === task.id" @click="void confirmDeleteUserTask(task)">删除</button>
                                  <button type="button" :disabled="taskMutationId === task.id" @click="cancelDeleteUserTask()">取消</button>
                                </template>
                                <template v-else>
                                  <button v-if="!isExecutableTask(task) && !task.completed" type="button" :disabled="taskMutationId === task.id" @click="void createTaskDraftFromTask(task)">转任务</button>
                                  <button v-if="isExecutableTask(task) && !task.completed" type="button" :disabled="taskMutationId === task.id" @click="void createTaskDraftFromTask(task)">任务详情</button>
                                  <button type="button" :disabled="taskMutationId === task.id" @click="startDeleteUserTask(task)">删除</button>
                                </template>
                              </span>
                            </div>
                            <div v-if="planRunsForTask(task.id).length > 0" class="plan-run-list compact-list">
                              <div v-for="run in planRunsForTask(task.id).slice(0, 3)" :key="run.runId" class="plan-run-row compact" :class="runStatusClass(run)">
                                <span class="plan-run-status" :class="runStatusClass(run)">{{ runStatusLabel(run) }}</span>
                                <strong>{{ runTimeLabel(run) }}</strong>
                                <em>{{ runTriggerLabel(run) }} · {{ runDeliveryLabel(run) }} · {{ runDurationLabel(run) }}</em>
                                <p>{{ runMessagePreview(run) || '无输出' }}</p>
                                <div v-if="run.executionMode === 'loop'" class="plan-loop-run">
                                  <div class="plan-loop-head">
                                    <span>{{ loopRunSummary(run) }}</span>
                                    <span class="plan-loop-actions">
                                      <button type="button" :disabled="loopRunMutationId.startsWith(run.runId)" @click="toggleLoopRunExpanded(run)">
                                        {{ isLoopRunExpanded(run) ? '收起' : '过程' }}
                                      </button>
                                      <button v-if="canPauseLoopRun(run)" type="button" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'pause')">暂停</button>
                                      <button v-if="canResumeLoopRun(run)" type="button" class="primary" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'resume')">继续</button>
                                      <button v-if="canCancelLoopRun(run)" type="button" class="danger" :disabled="loopRunMutationId.startsWith(run.runId)" @click="void controlLoopRun(run, 'cancel')">取消</button>
                                    </span>
                                  </div>
                                  <div v-if="isLoopRunExpanded(run)" class="plan-loop-events">
                                    <div v-if="run.loopEvents.length === 0" class="plan-loop-empty">暂无轮次记录</div>
                                    <div v-for="event in run.loopEvents" :key="`${event.runId}-${event.step}-${event.createdAt}-${event.status}`" class="plan-loop-event" :class="event.status">
                                      <span>第 {{ event.step }} 轮 · {{ loopEventStatusLabel(event) }}</span>
                                      <em>{{ event.durationMs === null ? '-' : runDurationLabel({ ...run, durationMs: event.durationMs }) }}</em>
                                      <p>{{ loopEventPreview(event) || '无输出' }}</p>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                        <div v-if="selectedPlanTaskId === 'custom'" class="task-entry-panel">
                          <form class="task-capture" @submit.prevent="void createUserTask()">
                            <input v-model="newTaskText" type="text" placeholder="记录任务，例如：明天上午 9 点提醒我检查日志" />
                            <button class="primary" type="submit" :disabled="taskMutationId === 'draft' || taskMutationId === 'confirm' || !newTaskText.trim()">
                              {{ taskMutationId === 'draft' ? '解析中' : '提交' }}
                            </button>
                          </form>
                        </div>
                        <div v-if="taskDraft && isTaskDraftVisible" class="task-draft-card">
                          <div class="task-draft-head">
                            <strong>解析确认</strong>
                            <span>{{ taskDraftSourceLabel(taskDraft) }}</span>
                          </div>
                          <div class="task-draft-grid">
                            <label class="wide">
                              <strong>任务内容</strong>
                              <input v-model="taskDraft.title" type="text" />
                            </label>
                            <label>
                              <strong>类型</strong>
                              <select v-model="taskDraft.mode" @change="normalizeTaskDraftSchedule()">
                                <option value="agent">自动任务</option>
                                <option value="reminder">提醒</option>
                                <option value="todo">待办事项（不提醒不执行）</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode !== 'todo'">
                              <strong>时间</strong>
                              <select :value="taskDraft.scheduleKind" @change="setTaskDraftScheduleKind($event)">
                                <option value="none">无时间</option>
                                <option value="once">一次性</option>
                                <option value="interval">间隔周期</option>
                                <option value="preset">常用预设</option>
                                <option value="cron">高级 cron</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'once'">
                              <strong>一次性时间</strong>
                              <input :value="taskDraftOnceLocalValue()" type="datetime-local" @input="setTaskDraftOnceAt($event)" />
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'interval'">
                              <strong>周期分钟</strong>
                              <input :value="taskDraftEveryMinutes()" type="number" min="1" step="1" @input="setTaskDraftEveryMinutes($event)" />
                            </label>
                            <label v-if="taskDraft.mode === 'agent'">
                              <strong>执行方式</strong>
                              <select v-model="taskDraft.delivery">
                                <option value="headless">后台执行</option>
                                <option value="new-session">新会话执行</option>
                                <option v-if="taskDraft.executionMode !== 'loop'" value="current-session">在绑定会话执行</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'reminder'">
                              <strong>提醒通道</strong>
                              <select v-model="taskDraft.channelTarget" :disabled="taskChannelOptions.length === 0">
                                <option v-if="taskChannelOptions.length === 0" value="">无可用通道</option>
                                <option v-for="option in taskChannelOptions" :key="option.id" :value="option.id">{{ option.label }}</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'agent'">
                              <strong>执行策略</strong>
                              <select v-model="taskDraft.executionMode">
                                <option value="single">普通执行</option>
                                <option value="loop">长任务</option>
                              </select>
                            </label>
                            <label v-if="taskDraft.mode === 'agent' && taskDraft.executionMode === 'loop'">
                              <strong>最大轮次</strong>
                              <input v-model.number="taskDraft.loopMaxSteps" type="number" min="1" max="20" step="1" />
                            </label>
                            <label v-if="taskDraft.mode === 'agent' && taskDraft.executionMode === 'loop'">
                              <strong>最长分钟</strong>
                              <input v-model.number="taskDraft.loopMaxMinutes" type="number" min="1" max="180" step="1" />
                            </label>
                            <div v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'preset'" class="wide task-choice-grid compact">
                              <strong>预设</strong>
                              <span>
                                <button
                                  v-for="preset in taskSchedulePresetOptions"
                                  :key="preset.id"
                                  type="button"
                                  :class="{ active: taskDraft.schedulePreset === preset.id }"
                                  @click="setTaskDraftPreset(preset.id)"
                                >{{ preset.label }}</button>
                              </span>
                            </div>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'cron'" class="wide">
                              <strong>cron 表达式</strong>
                              <input :value="taskDraft.cronExpr" type="text" placeholder="0 9 * * *" @input="setTaskDraftCronExpr($event)" />
                            </label>
                            <label v-if="taskDraft.mode !== 'todo' && taskDraft.scheduleKind === 'cron'">
                              <strong>时区</strong>
                              <input :value="taskDraft.cronTz" type="text" placeholder="Asia/Shanghai" @input="setTaskDraftCronTz($event)" />
                            </label>
                            <div v-if="taskDraft.notes.length > 0" class="wide"><strong>备注</strong><span>{{ taskDraft.notes.join('；') }}</span></div>
                          </div>
                          <div class="task-draft-actions">
                            <button type="button" :disabled="taskMutationId === 'confirm'" @click="cancelTaskDraft()">取消</button>
                            <button class="primary" type="button" :disabled="taskMutationId === 'confirm'" @click="void confirmTaskDraft()">
                              {{ taskMutationId === 'confirm' ? '保存中' : '确认保存' }}
                            </button>
                          </div>
                        </div>
                      </div>
                    </template>
                  </template>

      </section>
    </div>
  </main>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, nextTick } from "vue";
import { createAppClient, type AppHostContext } from "../../../extension-runtime/app-client";
import { useTaskManager } from "./task-manager";
import TaskConditionsEditor from "./TaskConditionsEditor.vue";
const dark = ref(false), active = ref(false);
let hostContext: AppHostContext | undefined;
const client = createAppClient({ name: "pinory-tasks",
  init(context, theme) { hostContext = context; dark.value = theme === "dark"; active.value = context.active; void loadTasksConfig(); },
  changed(context, theme) { hostContext = context; dark.value = theme === "dark"; const becameVisible = !active.value && context.active; active.value = context.active; if (becameVisible) void loadTasksConfig({silent: true}); },
  resourcesChanged() { void loadTasksConfig({silent: true}); },
});
const manager = useTaskManager({ panelVisible: active, callApi: body => {
  const draft = body.draft as { mode?: string; delivery?: string; executionMode?: string } | undefined;
  if (draft?.mode === "agent" && draft.delivery === "current-session" && draft.executionMode !== "loop") {
    if (!hostContext?.sessionId) throw new Error("请先选择会话，再保存当前会话任务");
    body = { ...body, sessionTarget: { sessionId: hostContext.sessionId, createSession: hostContext.sessionPending === true } };
  }
  return client.call(body.action === "read-config" ? "tasks.read" : "tasks.manage", body);
} });
const { tasksConfig, selectedPlanTaskId, newTaskText, taskDraft, taskMutationId, loopRunMutationId, editingTaskId, taskTitleDraft, deletingTaskId, planForm, isLoadingPlan, isSavingPlan, planError, planSaveStatus, isDreamPromptEditorOpen, taskChannelOptions, heartbeatTask, dreamTask, openUserTasks, completedUserTasks, openTaskItems, recurringUserTasks, visibleUserTasks, isTaskDraftVisible, selectedUserTaskPanelTitle, selectedUserTaskPanelCount, isUserTaskPanel, planMinutes, setPlanMinutes, taskStatusLabel, taskScheduleLabel, taskTimelineLabel, taskDraftSourceLabel, taskDraftEveryMinutes, setTaskDraftEveryMinutes, taskDraftOnceLocalValue, setTaskDraftOnceAt, setTaskDraftScheduleKind, setTaskDraftPreset, setTaskDraftCronExpr, setTaskDraftCronTz, normalizeTaskDraftSchedule, taskBadgeLabels, taskBadgeClass, hasActiveTaskRun, isExecutableTask, planRunsForTask, runStatusLabel, runTriggerLabel, runDeliveryLabel, runStatusClass, runTimeLabel, runDurationLabel, runMessagePreview, loopRunSummary, loopEventStatusLabel, loopEventPreview, isLoopRunExpanded, toggleLoopRunExpanded, canPauseLoopRun, canResumeLoopRun, canCancelLoopRun, loadTasksConfig, controlLoopRun, saveTasksConfig, resetDreamPrompt, createUserTask, createTaskDraftFromTask, confirmTaskDraft, cancelTaskDraft, setUserTaskCompletedFromEvent, startTaskTitleEdit, cancelTaskTitleEdit, saveTaskTitleEdit, startDeleteUserTask, cancelDeleteUserTask, confirmDeleteUserTask, taskSchedulePresetOptions } = manager;
client.setTools([
 {name: "select_task", description: "Select a task or scheduler panel in this view", inputSchema: {type: "object", properties: {id: {type: "string"}}, required: ["id"]}, async execute(args) {
   if (typeof args.id !== "string" || !tasksConfig.value?.tasks.some(task => task.id === args.id)) throw new Error("Task unavailable"); if (args.id === "heartbeat" || args.id === "dream") selectedPlanTaskId.value = args.id; else { selectedPlanTaskId.value = "custom"; await nextTick(); const node = document.querySelector('[data-task-id="' + CSS.escape(args.id) + '"]'); if (!node) throw new Error("Task row unavailable"); node.scrollIntoView({block: "nearest"}); node.classList.add("agent-selected"); } return {status: "applied", id: args.id};
 }},
 {name: "read_view_context", description: "Read selected task and unsaved form state", inputSchema: {type: "object"}, execute() {return {selectedTask: selectedPlanTaskId.value, dirty: manager.hasUnsavedChanges.value, draft: taskDraft.value};}},
 {name: "refresh", description: "Read current task data without discarding unsaved forms", inputSchema: {type: "object"}, async execute() {await loadTasksConfig({silent: true}); return {status: "applied"};}}
]);
watch([selectedPlanTaskId, taskDraft], () => {void client.updateContext({selectedTask: selectedPlanTaskId.value, draft: taskDraft.value});}, {deep: true});
const dirty = computed(() => manager.hasUnsavedChanges.value);
watch(dirty, value => { void client.dirty(value).catch(() => {}); });
onBeforeUnmount(() => client.dispose());
</script>
