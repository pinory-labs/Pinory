import { computed, defineComponent, nextTick, onBeforeUnmount, ref, watch } from "vue";
import MarkdownIt from "markdown-it";
import { thinkingLevels } from "./app/constants";
import type { AgentHealth, AgentState, Attachment, BootstrapData, ChatMessage, ChatMessageBlock, ChatMessageUsage, ConfigSummary, DialogKey, FilePreview, ForkMessage, MessagePage, Model, ModelConfigModel, ModelConfigProvider, ModelsConfigResponse, Project, ProjectFile, PromptFile, ResourceItem, Session, SessionStats, SessionTreeEntry, SessionTreeNode, SkillItem, SlashCommand, TaskDelivery, TaskDraft, TaskItem, TaskRun, TaskScheduleKind, TasksConfig, ThinkingLevelId, ThinkingLevelMap, ToolEntry, TopPanelKey } from "./app/types";

type BranchTreeRow = {
  id: string;
  label: string;
  role: string | null;
  skipped: number;
  isLast: boolean;
  parentLines: boolean[];
  isActive: boolean;
  isOnPath: boolean;
};

type ToolPresetId = "none" | "default" | "full" | "custom";
type SendThinkingLevelId = "auto" | ThinkingLevelId;
type SendThinkingLevelOption = {
  id: SendThinkingLevelId;
  label: string;
  description: string;
};
type BuiltinCommandId = "slash" | "referencePreview" | "skills" | "systemPrompt" | "exportHtml" | "compact";
type AgentPhase =
  | { kind: "waiting_model" }
  | { kind: "running_tools"; tools: Array<{ id: string; name: string }> }
  | null;
type RuntimeEventPayload = {
  type?: string;
  message?: unknown;
  assistantMessageEvent?: unknown;
  toolCallId?: unknown;
  toolName?: unknown;
  errorMessage?: unknown;
  aborted?: unknown;
};
type StreamingState = {
  isStreaming: boolean;
  streamingMessage: ChatMessage | null;
};
type StreamAction =
  | { type: "start" }
  | { type: "update"; message: ChatMessage }
  | { type: "finish_message" }
  | { type: "end" }
  | { type: "reset" };
type CommandSuggestion =
  | { kind: "piagent"; id: string; label: string; description: string; command: SlashCommand }
  | { kind: "builtin"; id: BuiltinCommandId; label: string; description: string };
type PlanTaskId = "heartbeat" | "dream";
type UserTaskPanelId = "custom" | "open" | "completed" | "recurring";
type PlanPanelId = PlanTaskId | UserTaskPanelId;
type TaskDraftMode = TaskDraft["mode"];
type ExtensionDraft = {
  globalEnabled: boolean;
  projectEnabled: boolean;
};
type PlanForm = {
  tickIntervalMs: number;
  maxDuePerTick: number;
  displayTriggeredMessages: boolean;
  dryRun: boolean;
  heartbeat: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    prompt: string;
  };
  dream: {
    enabled: boolean;
    intervalMs: number;
    firstDelayMs: number;
    maxFailures: number;
    govern: boolean;
    discover: boolean;
    prompt: string;
  };
};
type PlanSavePayload = Omit<PlanForm, "dream"> & {
  dream: Omit<PlanForm["dream"], "prompt"> & { prompt?: string };
};

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true
});

const serverOrigin =
  window.location.port === "30142"
    ? `${window.location.protocol}//${window.location.hostname}:30143`
    : window.location.origin;
const messagePageSize = 200;

function apiUrl(path: string): string {
  return `${serverOrigin}${path}`;
}

const toolPresetOptions: Array<{ id: Exclude<ToolPresetId, "custom">; label: string; description: string; tools: string[] }> = [
  { id: "none", label: "关闭", description: "不启用工具，纯聊天", tools: [] },
  { id: "default", label: "低", description: "read · bash · edit · write", tools: ["read", "bash", "edit", "write"] },
  { id: "full", label: "高", description: "read · bash · edit · write · grep · find · ls", tools: ["bash", "read", "edit", "write", "grep", "find", "ls"] }
];

const thinkingLevelDescriptions: Record<string, string> = {
  off: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高"
};

const taskSchedulePresetOptions = [
  { id: "every-morning", label: "每天早上", cron: "0 8 * * *" },
  { id: "every-evening", label: "每天晚上", cron: "0 18 * * *" },
  { id: "hourly", label: "每小时", cron: "0 * * * *" },
  { id: "weekdays", label: "工作日", cron: "0 9 * * 1-5" },
  { id: "weekly", label: "每周一", cron: "0 9 * * 1" },
  { id: "monthly", label: "每月1号", cron: "0 9 1 * *" }
] as const;

const builtinCommands: Array<{ id: BuiltinCommandId; label: string; description: string }> = [
  { id: "slash", label: "插入 /", description: "输入 PiAgent slash 命令" },
  { id: "referencePreview", label: "引用当前文件", description: "把右侧预览文件加入输入框" },
  { id: "skills", label: "Skill", description: "打开 Skill 管理" },
  { id: "systemPrompt", label: "提示词", description: "查看当前提示词" },
  { id: "exportHtml", label: "导出", description: "导出当前会话 HTML" },
  { id: "compact", label: "总结", description: "压缩当前上下文" }
];

type SettingsPanelId = "runtime" | "model" | "resources" | "about";

export default defineComponent({
  name: "App",
  setup() {
    const projects = ref<Project[]>([]);
    const sessions = ref<Session[]>([]);
    const projectFiles = ref<ProjectFile[]>([]);
    const messages = ref<ChatMessage[]>([]);
    const pendingMessages = ref<ChatMessage[]>([]);
    const models = ref<Model[]>([]);
    const commands = ref<SlashCommand[]>([]);
    const attachments = ref<Attachment[]>([]);
    const forkMessages = ref<ForkMessage[]>([]);
    const resources = ref<ResourceItem[]>([]);
    const skills = ref<SkillItem[]>([]);
    const selectedSkillPath = ref("");
    const isLoadingSkills = ref(false);
    const skillTogglePath = ref("");
    const skillError = ref("");
    const skillAddMode = ref(false);
    const skillPluginMode = ref(false);
    const skillInstallScope = ref<"global" | "project">("global");
    const skillSearchQuery = ref("");
    const skillSearchResults = ref<Array<{ package: string; installs: string; url: string }>>([]);
    const isSearchingSkills = ref(false);
    const skillSearchError = ref("");
    const installingSkillPackage = ref("");
    const extensionTogglePath = ref("");
    const extensionError = ref("");
    const extensionDrafts = ref<Record<string, ExtensionDraft>>({});
    const isSavingExtensions = ref(false);
    const extensionSaveStatus = ref("");
    const promptFiles = ref<PromptFile[]>([]);
    const configSummary = ref<ConfigSummary | null>(null);
    const tasksConfig = ref<TasksConfig | null>(null);
    const selectedPlanTaskId = ref<PlanPanelId>("custom");
    const newTaskText = ref("");
    const taskDraft = ref<TaskDraft | null>(null);
    const taskDraftTargetId = ref("");
    const taskMutationId = ref("");
    const editingTaskId = ref("");
    const taskTitleDraft = ref("");
    const deletingTaskId = ref("");
    const planForm = ref<PlanForm>(createDefaultPlanForm());
    const isLoadingPlan = ref(false);
    const isSavingPlan = ref(false);
    const planError = ref("");
    const planSaveStatus = ref("");
    const isDreamPromptEditorOpen = ref(false);
    const modelsConfig = ref<ModelsConfigResponse | null>(null);
    const tools = ref<ToolEntry[]>([]);
    const agentState = ref<AgentState | null>(null);
    const sessionStats = ref<SessionStats | null>(null);
    const sessionTree = ref<SessionTreeNode[]>([]);
    const activeLeafId = ref<string | null>(null);
    const systemPrompt = ref<string | null>(null);
    const activeProjectId = ref("");
    const activeSessionId = ref("");
    const isBlankSession = ref(false);
    const blankSessionId = ref("");
    const collapsedSessionIds = ref<Record<string, boolean>>({});
    const activeModelId = ref("");
    const sendModelId = ref("");
    const activeThinkingLevel = ref<ThinkingLevelId>("off");
    const sendThinkingLevel = ref<SendThinkingLevelId>("auto");
    const activeDialog = ref<DialogKey>(null);
    const settingsPanel = ref<SettingsPanelId>("runtime");
    const isProjectMenuOpen = ref(false);
    const isCustomProjectOpen = ref(false);
    const editingProjectId = ref<string | null>(null);
    const projectNameDraft = ref("");
    const renamingSessionId = ref<string | null>(null);
    const deletingSessionId = ref<string | null>(null);
    const sessionNameDraft = ref("");
    const expandedProjectFilePaths = ref<Record<string, boolean>>({});
    const providerNameOriginal = ref("sub2api");
    const providerNameDraft = ref("sub2api");
    const providerDisplayNameDraft = ref("sub2api");
    const providerBaseUrl = ref("http://127.0.0.1:8090/v1");
    const providerApiKey = ref("");
    const providerApiType = ref("openai-completions");
    const providerAuthHeader = ref(false);
    const providerDisableDeveloperRole = ref(false);
    const modelDrafts = ref<ModelConfigModel[]>([createModelDraft()]);
    const selectedModelIndex = ref<number | null>(0);
    const selectedProviderName = ref("");
    const collapsedProviders = ref<Record<string, boolean>>({});
    const fetchedProviderModelIds = ref<string[]>([]);
    const selectedFetchedModelIds = ref<Record<string, boolean>>({});
    const hasFetchedProviderModels = ref(false);
    const isFetchingProviderModels = ref(false);
    const testingModelKey = ref("");
    const modelTestResult = ref<{ ok: boolean; message: string; latencyMs?: number; status?: number } | null>(null);
    const modelSaveStatus = ref("");
    const showApiKey = ref(false);
    const isExplorerOpen = ref(true);
    const isRefreshingAll = ref(false);
    const isRefreshingFiles = ref(false);
    const isSidebarVisible = ref(true);
    const isRightPanelVisible = ref(false);
    const sidebarWidth = ref(readStoredNumber("piagentui.sidebarWidth", 260));
    const rightPanelWidth = ref(readStoredNumber("piagentui.rightPanelWidth", 320));
    const activeColumnResize = ref<"sidebar" | "right" | null>(null);
    const isDarkMode = ref(false);
    const activeTopPanel = ref<TopPanelKey | null>(null);
    const isModelDropdownOpen = ref(false);
    const isThinkingDropdownOpen = ref(false);
    const isToolPresetOpen = ref(false);
    const isCommandDropdownOpen = ref(false);
    const commandQuery = ref("");
    const highlightedCommandIndex = ref(0);
    const isStreaming = ref(false);
    const shouldHoldStreamScroll = ref(false);
    const streamState = ref<StreamingState>({ isStreaming: false, streamingMessage: null });
    const streamingMessage = computed(() => streamState.value.streamingMessage);
    const streamTextVisible = ref(false);
    const streamThinkingVisible = ref(false);
    const streamTextElement = ref<HTMLElement | null>(null);
    const streamThinkingElement = ref<HTMLElement | null>(null);
    const streamApproxChars = ref(0);
    const streamSpacerHeight = ref(240);
    const streamAccumulator = ref<ChatMessage | null>(null);
    const streamTargetMessage = ref<ChatMessage | null>(null);
    const shouldRefreshAfterStream = ref(false);
    const postAgentRefreshTimer = ref<number | null>(null);
    const streamStartedAt = ref<number | null>(null);
    const streamStatsUpdatedAt = ref(Date.now());
    const streamStatsTimer = ref<number | null>(null);
    const agentPhase = ref<AgentPhase>(null);
    const isCompacting = ref(false);
    const compactError = ref("");
    const compactErrorTimer = ref<number | null>(null);
    const compactStatus = ref("");
    const compactStatusKind = ref<"working" | "success" | "error">("working");
    const compactStatusTimer = ref<number | null>(null);
    const messageWindowTotal = ref(0);
    const messageWindowOffset = ref(0);
    const isLoadingEarlierMessages = ref(false);
    const previewResource = ref<FilePreview | null>(null);
    const previewMode = ref<"source" | "preview">("source");
    const previewWrapLines = ref(true);
    const expandedToolMessageId = ref<string | null>(null);
    const eventSource = ref<EventSource | null>(null);
    const refreshTimer = ref<number | null>(null);
    const messageList = ref<HTMLElement | null>(null);
    const initialMessageScrollDone = ref(false);
    const isPreservingMessageScroll = ref(false);
    const pendingScrollToUserMessageId = ref("");
    const draftInput = ref<HTMLTextAreaElement | null>(null);
    const apiKeyInput = ref<HTMLInputElement | null>(null);
    const fileInput = ref<HTMLInputElement | null>(null);
    const customProjectInput = ref<HTMLInputElement | null>(null);
    const newProjectName = ref("");
    const customProjectPath = ref("");
    const customProjectError = ref("");
    const customProjectMode = ref<"default" | "custom" | null>(null);
    const isCreatingDefaultProject = ref(false);
    const draft = ref("");
    const isDraftComposing = ref(false);
    const lastDraftCompositionEndAt = ref(0);
    const notice = ref("正在连接 PiAgent...");
    const agentHealth = ref<AgentHealth | null>(null);
    let directStreamText = "";
    let directStreamThinking = "";
    let directStreamApproxChars = 0;
    const fallbackProject: Project = { id: "", name: "未选择项目", path: "", summary: "" };
    const fallbackSession: Session = { id: "", projectId: "", title: "新会话", time: "", branch: "主线", depth: 0 };
    const fallbackModel: Model = { id: "", label: "未配置模型", provider: "", modelId: "", api: "", note: "", reasoning: false, thinkingLevelMap: {} };
    const apiOptions = [
      { id: "openai-completions", label: "OpenAI Chat Completions" },
      { id: "openai-responses", label: "OpenAI Responses" },
      { id: "anthropic-messages", label: "Anthropic Messages" },
      { id: "google-generative-ai", label: "Google Generative AI" }
    ];
    const thinkingCompatOptions = [
      { id: "", label: "默认" },
      { id: "deepseek", label: "DeepSeek" },
      { id: "openrouter", label: "OpenRouter" },
      { id: "qwen", label: "Qwen" },
      { id: "together", label: "Together" }
    ];

    const activeProject = computed(() => projects.value.find((project) => project.id === activeProjectId.value) ?? projects.value[0] ?? fallbackProject);
    const activeProjectFiles = computed(() => visibleProjectFiles(projectFiles.value, expandedProjectFilePaths.value));
    const skillResources = computed(() => resources.value.filter((resource) => resource.type === "skill"));
    const selectedSkill = computed(() => skills.value.find((skill) => skill.filePath === selectedSkillPath.value) ?? skills.value[0] ?? null);
    const skillGroups = computed(() => [
      { id: "project", label: "项目", skills: skills.value.filter((skill) => skillSourceLabel(skill) === "项目") },
      { id: "global", label: "全局", skills: skills.value.filter((skill) => skillSourceLabel(skill) === "全局") },
      { id: "builtin", label: "内置", skills: skills.value.filter((skill) => skillSourceLabel(skill) === "内置") },
      { id: "path", label: "路径", skills: skills.value.filter((skill) => skillSourceLabel(skill) === "路径") }
    ].filter((group) => group.skills.length > 0));
    const promptResources = computed(() => resources.value.filter((resource) => resource.type === "prompt"));
    const extensionResources = computed(() => resources.value.filter((resource) => resource.type === "extension"));
    const enabledExtensionCount = computed(() => extensionResources.value.filter((resource) => resource.enabled).length);
    const hasExtensionDraftChanges = computed(() => extensionResources.value.some((resource) => extensionDraftChanged(resource)));
    const settingsResourceCount = computed(() => resources.value.length);
    const existingPromptFiles = computed(() => promptFiles.value.filter((file) => file.exists));
    const heartbeatTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "heartbeat") ?? null);
    const dreamTask = computed(() => tasksConfig.value?.tasks.find((task) => task.id === "dream") ?? null);
    const customPlanTasks = computed(() => tasksConfig.value?.tasks.filter((task) => !task.builtIn) ?? []);
    const openUserTasks = computed(() => customPlanTasks.value.filter((task) => !task.completed));
    const completedUserTasks = computed(() => customPlanTasks.value.filter((task) => task.completed));
    const openTaskItems = computed(() => openUserTasks.value.filter((task) => isExecutableTask(task)));
    const recurringUserTasks = computed(() => openUserTasks.value.filter((task) => isRecurringTask(task)));
    const visibleUserTasks = computed(() => {
      if (selectedPlanTaskId.value === "open") return openTaskItems.value;
      if (selectedPlanTaskId.value === "completed") return completedUserTasks.value;
      if (selectedPlanTaskId.value === "recurring") return recurringUserTasks.value;
      return openUserTasks.value;
    });
    const selectedUserTaskPanelTitle = computed(() => {
      if (selectedPlanTaskId.value === "open") return "未完成任务";
      if (selectedPlanTaskId.value === "completed") return "已完成事项";
      if (selectedPlanTaskId.value === "recurring") return "周期任务";
      return "待办事项";
    });
    const selectedUserTaskPanelCount = computed(() => visibleUserTasks.value.length);
    const isUserTaskPanel = computed(() => selectedPlanTaskId.value === "custom" || selectedPlanTaskId.value === "open" || selectedPlanTaskId.value === "completed" || selectedPlanTaskId.value === "recurring");
    const planRuns = computed(() => tasksConfig.value?.runs ?? []);
    const planRunStats = computed(() => ({
      total: planRuns.value.length,
      errors: planRuns.value.filter((run) => run.status === "error").length,
      success: planRuns.value.filter((run) => run.status === "success").length,
      skipped: planRuns.value.filter((run) => run.status === "skipped").length
    }));
    const activeBranchPathIds = computed(() => buildActivePath(sessionTree.value, activeLeafId.value));
    const branchRootNode = computed(() => {
      if (sessionTree.value.length === 0) return null;
      return compressSessionTreeNode(sessionTree.value[0]).node;
    });
    const branchRows = computed(() => {
      const rootNode = branchRootNode.value;
      if (!rootNode || !sessionTreeHasBranch(sessionTree.value)) return [];
      return flattenBranchRows(rootNode.children, activeBranchPathIds.value);
    });
    const branchEmptyText = computed(() => {
      if (isBlankSession.value || !activeSessionId.value) return "没有活动会话";
      if (!sessionTreeHasBranch(sessionTree.value) || branchRows.value.length === 0) return "当前会话没有分支";
      return "";
    });
    const visibleSessions = computed(() => {
      const projectSessions = sessions.value.filter((session) => session.projectId === activeProjectId.value);
      const result: Session[] = [];
      const collapsedDepths: number[] = [];

      for (const session of projectSessions) {
        while (collapsedDepths.length > 0 && collapsedDepths[collapsedDepths.length - 1] >= session.depth) {
          collapsedDepths.pop();
        }
        if (collapsedDepths.length > 0) continue;
        result.push(session);
        if (collapsedSessionIds.value[session.id]) {
          collapsedDepths.push(session.depth);
        }
      }

      return result;
    });
    const activeSession = computed(() => {
      if (isBlankSession.value) {
        return { id: blankSessionId.value, projectId: activeProjectId.value, title: "空白会话", time: "", branch: "草稿", depth: 0 };
      }
      return sessions.value.find((session) => session.id === activeSessionId.value) ?? visibleSessions.value[0] ?? sessions.value[0] ?? fallbackSession;
    });
    const activeModel = computed(() => models.value.find((model) => model.id === activeModelId.value) ?? models.value[0] ?? fallbackModel);
    const sendModel = computed(() => models.value.find((model) => model.id === sendModelId.value) ?? models.value[0] ?? fallbackModel);
    const visibleMessages = computed(() => {
      const pairedToolCallIds = collectToolCallIds(messages.value);
      const displayMessages = messages.value.filter((message) => shouldShowMessage(message, pairedToolCallIds));
      return [
        ...displayMessages,
        ...pendingMessages.value.filter((pending) => !hasMatchingRealMessage(pending))
      ];
    });
    const hasEarlierMessages = computed(() => messageWindowOffset.value > 0);
    const messageWindowSummary = computed(() => (
      messageWindowTotal.value > messages.value.length
        ? `已显示 ${messages.value.length} / ${messageWindowTotal.value} 条`
        : ""
    ));
    const visibleStreamingMessage = computed(() => {
      const message = streamingMessage.value;
      if (!message) return null;
      if (streamTextVisible.value || streamThinkingVisible.value) return message;
      return shouldShowMessage(message, collectToolCallIds(messages.value)) ? message : null;
    });
    const streamingTokenStats = computed(() => {
      const message = streamTargetMessage.value ?? streamingMessage.value;
      if (!message) return { estimatedTokens: 0, tokensPerSecond: null as number | null };
      const estimatedTokens = Math.round(streamApproxChars.value / 4);
      const startedAt = streamStartedAt.value ?? streamStatsUpdatedAt.value;
      const elapsedSeconds = Math.max(0, (streamStatsUpdatedAt.value - startedAt) / 1000);
      const tokensPerSecond = estimatedTokens > 0 && elapsedSeconds > 0.5 ? estimatedTokens / elapsedSeconds : null;
      return { estimatedTokens, tokensPerSecond };
    });
    const lastVisibleMessageId = computed(() => {
      const list = visibleMessages.value;
      return list.length > 0 ? list[list.length - 1]?.id ?? "" : "";
    });
    const availableThinkingLevels = computed(() => {
      if (!sendModel.value.reasoning) return thinkingLevels.filter((level) => level.id === "off");
      return thinkingLevels.filter((level) => isThinkingLevelAvailable(sendModel.value.thinkingLevelMap, level.id));
    });
    const availableSendThinkingLevels = computed<SendThinkingLevelOption[]>(() => [
      { id: "auto", label: "自动", description: "沿用默认设置" },
      ...availableThinkingLevels.value.map((level) => ({
        id: level.id,
        label: level.label,
        description: thinkingLevelDescriptions[level.id] ?? level.label
      }))
    ]);
    const selectedModelDraft = computed(() =>
      selectedModelIndex.value === null ? null : modelDrafts.value[selectedModelIndex.value] ?? null
    );
    const selectedProviderDisplayName = computed(() => providerDisplayNameDraft.value || providerNameDraft.value || "新供应商");
    const selectedFetchedModelCount = computed(() =>
      fetchedProviderModelIds.value.filter((modelId) => selectedFetchedModelIds.value[modelId]).length
    );
    const currentToolPreset = computed<ToolPresetId>(() => {
      const activeNames = tools.value.filter((tool) => tool.active).map((tool) => tool.name).sort().join(",");
      for (const preset of toolPresetOptions) {
        if ([...preset.tools].sort().join(",") === activeNames) return preset.id;
      }
      return activeNames ? "custom" : "none";
    });
    const currentToolPresetLabel = computed(() => {
      if (currentToolPreset.value === "custom") return "自定义";
      return toolPresetOptions.find((preset) => preset.id === currentToolPreset.value)?.label ?? "低";
    });
    const commandSuggestions = computed<CommandSuggestion[]>(() => {
      const query = commandQuery.value.trim().replace(/^\/+/, "").toLowerCase();
      const piagentCommands = commands.value.map((command) => ({
        kind: "piagent" as const,
        id: `${command.source || "command"}:${command.name}`,
        label: `/${command.name}`,
        description: command.description || command.source || "PiAgent 命令",
        command
      }));
      const uiCommands = builtinCommands.map((command) => ({
        kind: "builtin" as const,
        id: command.id,
        label: command.label,
        description: command.description
      }));
      const allSuggestions: CommandSuggestion[] = [...piagentCommands, ...uiCommands];
      if (!query) return allSuggestions;
      return allSuggestions.filter((item) => {
        const text = `${item.label} ${item.description}`.toLowerCase();
        return text.includes(query);
      });
    });
    const hasPiAgentCommands = computed(() => commandSuggestions.value.some((command) => command.kind === "piagent"));
    const hasBuiltinCommandSuggestions = computed(() => commandSuggestions.value.some((command) => command.kind === "builtin"));
    const previewDataUrl = computed(() => {
      const preview = previewResource.value;
      if (!preview?.contentBase64) return "";
      return `data:${preview.mime};base64,${preview.contentBase64}`;
    });
    const previewDownloadUrl = computed(() => {
      if (!previewResource.value) return "";
      return `/api/file-download?projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(projectRelativePreviewPath(previewResource.value))}`;
    });
    const isPreviewMarkdown = computed(() => previewResource.value?.kind === "text" && previewResource.value.language === "markdown");
    const isPreviewHtml = computed(() => previewResource.value?.kind === "text" && previewResource.value.language === "html");
    const previewLineCount = computed(() => (previewResource.value?.content ?? "").split(/\r?\n/).length);
    const workspaceStyle = computed(() => {
      if (isSidebarVisible.value && isRightPanelVisible.value) {
        return {
          gridTemplateColumns: `${sidebarWidth.value}px 6px minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
        };
      }
      if (isSidebarVisible.value) {
        return {
          gridTemplateColumns: `${sidebarWidth.value}px 6px minmax(0, 1fr)`
        };
      }
      if (isRightPanelVisible.value) {
        return {
          gridTemplateColumns: `minmax(0, 1fr) 6px ${rightPanelWidth.value}px`
        };
      }
      return {
        gridTemplateColumns: "minmax(0, 1fr)"
      };
    });
    const thinkingLabel = computed(
      () => sendThinkingLevel.value === "auto"
        ? "自动"
        : thinkingLevels.find((level) => level.id === sendThinkingLevel.value)?.label ?? "中"
    );
    const sidebarToggleTitle = computed(() => (isSidebarVisible.value ? "隐藏侧边栏" : "显示侧边栏"));
    const rightPanelToggleTitle = computed(() => (isRightPanelVisible.value ? "隐藏右侧栏" : "显示右侧栏"));
    const themeToggleTitle = computed(() => (isDarkMode.value ? "切换浅色模式" : "切换深色模式"));
    const topbarStats = computed(() => [
      { label: "消息", value: formatStat(sessionStats.value?.totalMessages ?? agentState.value?.messageCount ?? 0) },
      { label: "输入", value: formatStat(sessionStats.value?.tokens.input ?? 0) },
      { label: "输出", value: formatStat(sessionStats.value?.tokens.output ?? 0) },
      { label: "上下文", value: formatContextPercent(sessionStats.value?.contextUsage?.percentage) }
    ]);
    const modelSetupHint = computed(() => {
      if (models.value.length > 0) return "";
      const providers = modelsConfig.value?.providers ?? [];
      if (providers.length === 0) return "还没有配置模型供应商。先添加 provider、API 地址、API Key 和模型 ID。";
      const unresolvedEnvKeys = providers
        .map((provider) => provider.apiKey.trim())
        .filter((apiKey) => apiKey.startsWith("$"));
      if (unresolvedEnvKeys.length > 0) {
        return `models.json 已配置供应商，但环境变量 ${Array.from(new Set(unresolvedEnvKeys)).join("、")} 当前没有解析到真实值。可以设置环境变量，或直接在这里保存真实 API Key。`;
      }
      return "models.json 已配置供应商，但 PiAgent 仍判断没有可用授权。检查 API Key、authHeader 和 provider 名称后保存并重载。";
    });

    function createDefaultPlanForm(): PlanForm {
      return {
        tickIntervalMs: 60000,
        maxDuePerTick: 1,
        displayTriggeredMessages: true,
        dryRun: false,
        heartbeat: {
          enabled: false,
          intervalMs: 15 * 60000,
          firstDelayMs: 15 * 60000,
          maxFailures: 3,
          prompt: ""
        },
        dream: {
          enabled: false,
          intervalMs: 24 * 60 * 60000,
          firstDelayMs: 24 * 60 * 60000,
          maxFailures: 3,
          govern: true,
          discover: false,
          prompt: ""
        }
      };
    }

    function createPlanForm(config: TasksConfig): PlanForm {
      const heartbeat = config.tasks.find((task) => task.id === "heartbeat");
      const dream = config.tasks.find((task) => task.id === "dream");
      const fallback = createDefaultPlanForm();
      return {
        tickIntervalMs: config.tickIntervalMs,
        maxDuePerTick: config.maxDuePerTick,
        displayTriggeredMessages: true,
        dryRun: config.dryRun,
        heartbeat: {
          enabled: heartbeat?.enabled ?? fallback.heartbeat.enabled,
          intervalMs: heartbeat?.intervalMs ?? fallback.heartbeat.intervalMs,
          firstDelayMs: heartbeat?.firstDelayMs ?? fallback.heartbeat.firstDelayMs,
          maxFailures: heartbeat?.maxFailures ?? fallback.heartbeat.maxFailures,
          prompt: heartbeat?.prompt ?? fallback.heartbeat.prompt
        },
        dream: {
          enabled: dream?.enabled ?? fallback.dream.enabled,
          intervalMs: dream?.intervalMs ?? fallback.dream.intervalMs,
          firstDelayMs: dream?.firstDelayMs ?? fallback.dream.firstDelayMs,
          maxFailures: dream?.maxFailures ?? fallback.dream.maxFailures,
          govern: dream?.govern ?? fallback.dream.govern,
          discover: dream?.discover ?? fallback.dream.discover,
          prompt: dream?.prompt ?? fallback.dream.prompt
        }
      };
    }

    function normalizePlanForm(form: PlanForm): PlanForm {
      const minute = 60000;
      return {
        tickIntervalMs: clampDurationMs(form.tickIntervalMs, 5000, 24 * 60 * minute),
        maxDuePerTick: clampIntegerInput(form.maxDuePerTick, 1, 20),
        displayTriggeredMessages: true,
        dryRun: form.dryRun,
        heartbeat: {
          enabled: form.heartbeat.enabled,
          intervalMs: clampDurationMs(form.heartbeat.intervalMs, 5000, 365 * 24 * 60 * minute),
          firstDelayMs: clampDurationMs(form.heartbeat.firstDelayMs, 0, 365 * 24 * 60 * minute),
          maxFailures: clampIntegerInput(form.heartbeat.maxFailures, 0, 100),
          prompt: form.heartbeat.prompt.trim()
        },
        dream: {
          enabled: form.dream.enabled,
          intervalMs: clampDurationMs(form.dream.intervalMs, 5000, 365 * 24 * 60 * minute),
          firstDelayMs: clampDurationMs(form.dream.firstDelayMs, 0, 365 * 24 * 60 * minute),
          maxFailures: clampIntegerInput(form.dream.maxFailures, 0, 100),
          govern: form.dream.govern,
          discover: form.dream.discover,
          prompt: form.dream.prompt.trim()
        }
      };
    }

    function planMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs"): number {
      const source = taskId === "heartbeat" ? planForm.value.heartbeat : planForm.value.dream;
      return Math.round(source[field] / 60000);
    }

    function planTickMinutes(): number {
      return Math.round(planForm.value.tickIntervalMs / 60000);
    }

    function setPlanTickMinutes(event: Event) {
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      planForm.value.tickIntervalMs = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
    }

    function setPlanMinutes(taskId: PlanTaskId, field: "intervalMs" | "firstDelayMs", event: Event) {
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      const value = Number.isFinite(minutes) ? Math.max(0, Math.floor(minutes)) * 60000 : 0;
      if (taskId === "heartbeat") {
        planForm.value.heartbeat[field] = value;
      } else {
        planForm.value.dream[field] = value;
      }
    }

    function taskStatusLabel(task: TaskItem | null) {
      if (!task) return "未加载";
      if (task.completed) return "已完成";
      if (task.kind === "reminder" && task.onceAt && Date.parse(task.onceAt) <= Date.now()) return "到期";
      if (task.kind === "todo") return "待办";
      if (!task.enabled) return "已停用";
      if (task.lastStatus) return task.lastStatus;
      if (task.nextRunAt) return `下次 ${formatPlanTime(task.nextRunAt)}`;
      return "等待调度";
    }

    function taskScheduleLabel(task: TaskItem | null) {
      if (!task) return "";
      if (task.kind === "todo") return task.completed ? "已完成" : "待办";
      if (task.onceAt) return `一次性：${formatPlanTime(task.onceAt)}`;
      if (task.scheduleKind === "preset") return taskPresetLabel(task.schedulePreset);
      if (task.scheduleKind === "cron") return `cron：${task.scheduleCronExpr || "-"}`;
      const interval = task.intervalMs ? formatDurationLabel(task.intervalMs) : "-";
      const firstDelay = task.firstDelayMs ? formatDurationLabel(task.firstDelayMs) : "立即";
      return `每 ${interval}，首次 ${firstDelay}`;
    }

    function taskDraftModeLabel(draft: TaskDraft | null) {
      if (!draft) return "";
      if (draft.mode === "agent") return "自动任务";
      if (draft.mode === "reminder") return "到点提醒";
      return "普通待办";
    }

    function taskDraftScheduleLabel(draft: TaskDraft | null) {
      if (!draft || draft.scheduleKind === "none") return "无时间";
      if (draft.scheduleKind === "once") return draft.onceAt ? formatPlanTime(draft.onceAt) : "一次性时间未识别";
      if (draft.scheduleKind === "preset") return taskPresetLabel(draft.schedulePreset);
      if (draft.scheduleKind === "cron") return `cron：${draft.cronExpr || "-"}`;
      const interval = draft.everyMs ? formatDurationLabel(draft.everyMs) : "-";
      const firstDelay = draft.firstDelayMs ? formatDurationLabel(draft.firstDelayMs) : "立即";
      return `每 ${interval}，首次 ${firstDelay}`;
    }

    function taskDraftSourceLabel(draft: TaskDraft | null) {
      if (!draft) return "";
      const source = draft.source === "ai" ? "AI 草案" : "规则兜底";
      const confidence = draft.confidence === "high" ? "高置信" : draft.confidence === "medium" ? "中置信" : "低置信";
      return `${source} · ${confidence}`;
    }

    function taskDraftEveryMinutes() {
      const everyMs = taskDraft.value?.everyMs ?? 60 * 60000;
      return Math.max(1, Math.round(everyMs / 60000));
    }

    function setTaskDraftEveryMinutes(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      const minutes = input ? Number(input.value) : NaN;
      const value = (Number.isFinite(minutes) ? Math.max(1, Math.floor(minutes)) : 1) * 60000;
      taskDraft.value.everyMs = value;
      if (taskDraft.value.firstDelayMs === null || taskDraft.value.firstDelayMs === undefined) {
        taskDraft.value.firstDelayMs = value;
      }
    }

    function taskDraftOnceLocalValue() {
      return toDateTimeLocalValue(taskDraft.value?.onceAt ?? "");
    }

    function setTaskDraftOnceAt(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.onceAt = fromDateTimeLocalValue(input?.value ?? "");
    }

    function setTaskDraftScheduleKind(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLSelectElement | null;
      taskDraft.value.scheduleKind = normalizeTaskScheduleKind(input?.value);
      normalizeTaskDraftSchedule();
    }

    function setTaskDraftPreset(value: TaskDraft["schedulePreset"]) {
      if (!taskDraft.value) return;
      taskDraft.value.schedulePreset = value;
      taskDraft.value.scheduleKind = "preset";
    }

    function setTaskDraftCronExpr(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.cronExpr = input?.value ?? "";
    }

    function setTaskDraftCronTz(event: Event) {
      if (!taskDraft.value) return;
      const input = event.target as HTMLInputElement | null;
      taskDraft.value.cronTz = input?.value ?? "";
    }

    function normalizeTaskDraftSchedule() {
      const draft = taskDraft.value;
      if (!draft) return;
      if (draft.scheduleKind === "once" && !draft.onceAt) {
        draft.onceAt = new Date(Date.now() + 60 * 60000).toISOString();
      }
      if (draft.scheduleKind === "interval" && !draft.everyMs) {
        draft.everyMs = 60 * 60000;
        draft.firstDelayMs = 60 * 60000;
      }
      if (draft.scheduleKind === "preset" && !draft.schedulePreset) {
        draft.schedulePreset = "every-morning";
      }
      if (draft.scheduleKind === "cron" && !draft.cronExpr) {
        draft.cronExpr = "0 9 * * *";
        draft.cronTz = draft.cronTz || "Asia/Shanghai";
      }
    }

    function normalizeTaskScheduleKind(value: unknown): TaskScheduleKind {
      if (value === "once" || value === "interval" || value === "preset" || value === "cron") return value;
      return "none";
    }

    function toDateTimeLocalValue(value: string) {
      const date = value ? new Date(value) : null;
      if (!date || !Number.isFinite(date.getTime())) return "";
      const offsetMs = date.getTimezoneOffset() * 60000;
      return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
    }

    function fromDateTimeLocalValue(value: string) {
      if (!value) return "";
      const date = new Date(value);
      return Number.isFinite(date.getTime()) ? date.toISOString() : "";
    }

    function taskBadgeLabels(task: TaskItem) {
      const labels = task.completed ? ["已完成"] : [];
      if (task.kind === "agent") labels.push("自动任务");
      if (task.kind === "reminder") labels.push("提醒");
      if (isRecurringTask(task)) labels.push("周期");
      if (!task.enabled && task.kind !== "todo" && !task.completed) labels.push("未启用");
      if (task.lastStatus === "queued") labels.push("执行中");
      if (task.lastStatus === "error" || task.lastError) labels.push("执行失败");
      return Array.from(new Set(labels));
    }

    function taskBadgeClass(label: string) {
      if (label === "执行失败") return "error";
      if (label === "执行中") return "running";
      if (label === "已完成") return "done";
      if (label === "周期") return "cycle";
      if (label === "自动任务") return "agent";
      return "";
    }

    function isExecutableTask(task: TaskItem) {
      return task.kind === "agent" || task.kind === "reminder";
    }

    function isRecurringTask(task: TaskItem) {
      return task.scheduleKind === "interval" || task.scheduleKind === "preset" || task.scheduleKind === "cron";
    }

    function taskPresetLabel(value: TaskDraft["schedulePreset"]) {
      return taskSchedulePresetOptions.find((item) => item.id === value)?.label ?? "预设";
    }

    function planRunsForTask(taskId: string) {
      return planRuns.value.filter((run) => run.taskId === taskId);
    }

    function runStatusLabel(run: TaskRun) {
      if (run.status === "success") return "成功";
      if (run.status === "error") return "失败";
      if (run.status === "skipped") return "跳过";
      if (run.status === "dry-run") return "演练";
      return "已投递";
    }

    function runTriggerLabel(run: TaskRun) {
      return run.trigger === "manual" ? "手动" : "自动";
    }

    function runDeliveryLabel(run: TaskRun) {
      if (run.delivery === "headless") return "后台";
      if (run.delivery === "current-session") return run.displayed === false ? "当前会话-隐藏" : "当前会话";
      return "不投递";
    }

    function runStatusClass(run: TaskRun) {
      return {
        success: run.status === "success",
        error: run.status === "error",
        skipped: run.status === "skipped",
        queued: run.status === "queued",
        dry: run.status === "dry-run"
      };
    }

    function runTimeLabel(run: TaskRun) {
      return run.finishedAt ? formatPlanTime(run.finishedAt) : formatPlanTime(run.startedAt || run.createdAt);
    }

    function runDurationLabel(run: TaskRun) {
      return typeof run.durationMs === "number" ? formatDurationLabel(run.durationMs) : "-";
    }

    function runMessagePreview(run: TaskRun) {
      const text = run.message.trim().replace(/\s+/g, " ");
      return text.length > 180 ? `${text.slice(0, 180)}...` : text;
    }

    function createModelDraft(model: Partial<ModelConfigModel> = {}): ModelConfigModel {
      return {
        id: model.id ?? "",
        name: model.name ?? "",
        api: model.api ?? "",
        baseUrl: model.baseUrl ?? "",
        reasoning: model.reasoning ?? false,
        thinkingCompat: model.thinkingCompat ?? "",
        thinkingLevelMap: { ...(model.thinkingLevelMap ?? {}) },
        developerRoleMode: model.developerRoleMode ?? "inherit",
        maxTokensField: model.maxTokensField ?? "",
        input: model.input && model.input.length > 0 ? [...model.input] : ["text"],
        contextWindow: model.contextWindow ?? null,
        maxTokens: model.maxTokens ?? null
      };
    }

    function resetFetchedProviderModels() {
      fetchedProviderModelIds.value = [];
      selectedFetchedModelIds.value = {};
      hasFetchedProviderModels.value = false;
      isFetchingProviderModels.value = false;
    }

    function createFetchedModelSelection(modelIds: string[]) {
      const existingModelIds = new Set(modelDrafts.value.map((model) => model.id.trim()).filter(Boolean));
      const previousSelection = selectedFetchedModelIds.value;
      const selection: Record<string, boolean> = {};
      for (const modelId of modelIds) {
        selection[modelId] = previousSelection[modelId] ?? existingModelIds.has(modelId);
      }
      return selection;
    }

    function setFetchedModelSelected(modelId: string, event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      selectedFetchedModelIds.value = {
        ...selectedFetchedModelIds.value,
        [modelId]: target.checked
      };
    }

    function buildModelsForSave() {
      const currentModels = modelDrafts.value.filter((model) => model.id.trim());
      if (!hasFetchedProviderModels.value) return currentModels;

      const fetchedModelIds = new Set(fetchedProviderModelIds.value);
      const selectedModelIds = fetchedProviderModelIds.value.filter((modelId) => selectedFetchedModelIds.value[modelId]);
      const currentModelsById = new Map(currentModels.map((model) => [model.id.trim(), model]));
      return [
        ...currentModels.filter((model) => !fetchedModelIds.has(model.id.trim())),
        ...selectedModelIds.map((modelId) => currentModelsById.get(modelId) ?? createModelDraft({ id: modelId }))
      ];
    }

    function isThinkingLevelAvailable(map: ThinkingLevelMap, level: ThinkingLevelId) {
      if (level === "xhigh") return map.xhigh !== undefined && map.xhigh !== null;
      return map[level] !== null;
    }

    function thinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId) {
      if (!(level in model.thinkingLevelMap)) return "inherit";
      return model.thinkingLevelMap[level] === null ? "disabled" : "mapped";
    }

    function setThinkingLevelMode(model: ModelConfigModel, level: ThinkingLevelId, mode: string) {
      if (mode === "inherit") {
        const next = { ...model.thinkingLevelMap };
        delete next[level];
        model.thinkingLevelMap = next;
        return;
      }
      model.thinkingLevelMap = {
        ...model.thinkingLevelMap,
        [level]: mode === "disabled" ? null : defaultThinkingLevelValue(level)
      };
    }

    function setThinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId, value: string) {
      model.thinkingLevelMap = {
        ...model.thinkingLevelMap,
        [level]: value.trim()
      };
    }

    function handleThinkingLevelModeChange(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
      setThinkingLevelMode(model, level, event.target instanceof HTMLSelectElement ? event.target.value : "inherit");
    }

    function handleThinkingLevelValueInput(model: ModelConfigModel, level: ThinkingLevelId, event: Event) {
      setThinkingLevelValue(model, level, event.target instanceof HTMLInputElement ? event.target.value : "");
    }

    function thinkingLevelValue(model: ModelConfigModel, level: ThinkingLevelId) {
      const value = model.thinkingLevelMap[level];
      return typeof value === "string" ? value : defaultThinkingLevelValue(level);
    }

    function defaultThinkingLevelValue(level: ThinkingLevelId) {
      return level === "xhigh" ? "max" : level;
    }

    function isThinkingLevelMap(value: unknown): value is ThinkingLevelMap {
      if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
      return Object.entries(value).every(([key, item]) =>
        ["off", "minimal", "low", "medium", "high", "xhigh"].includes(key) &&
        (item === null || typeof item === "string")
      );
    }

    function clampActiveThinkingLevel() {
      if (availableThinkingLevels.value.some((level) => level.id === activeThinkingLevel.value)) return;
      activeThinkingLevel.value = availableThinkingLevels.value[0]?.id ?? "off";
    }

    function clampSendThinkingLevel() {
      if (sendThinkingLevel.value === "auto") return;
      if (availableThinkingLevels.value.some((level) => level.id === sendThinkingLevel.value)) return;
      sendThinkingLevel.value = "auto";
    }

    async function refreshHealth() {
      try {
        const response = await fetch("/api/health");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as AgentHealth;
        agentHealth.value = data;
        notice.value = data.ok
          ? `已连接 PiAgent ${data.piVersion ?? ""}，数据目录：${data.agentDir}`
          : `PiAgent 状态：${data.status}`;
      } catch (error) {
        notice.value = `PiAgent 后端未连接：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function refreshAll() {
      if (isRefreshingAll.value) return;
      isRefreshingAll.value = true;
      notice.value = "正在刷新...";
      try {
        const previousProjectId = activeProjectId.value;
        const projectsResponse = await fetch("/api/projects");
        if (projectsResponse.ok) {
          const data = (await projectsResponse.json()) as { projects: Project[] };
          projects.value = data.projects;
          activeProjectId.value = projects.value.some((project) => project.id === previousProjectId)
            ? previousProjectId
            : projects.value[0]?.id ?? "";
        }
        if (activeProjectId.value) {
          await fetch("/api/active-project", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: activeProjectId.value })
          });
        }
        await refreshHealth();
        await loadProjectDetails(activeProjectId.value);
        await Promise.all([
          loadModels(),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          loadPromptFiles(),
          loadTasksConfig(),
          loadRuntimeState(),
          loadSessionTree()
        ]);
        notice.value = "已刷新。";
      } catch (error) {
        notice.value = `刷新失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isRefreshingAll.value = false;
      }
    }

    async function loadBootstrap() {
      try {
        const response = await fetch("/api/bootstrap");
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as BootstrapData;
        agentHealth.value = data.health;
        projects.value = data.projects;
        sessions.value = data.sessions;
        projectFiles.value = data.files;
        applyMessagePage(data.messagePage ?? {
          messages: data.messages,
          total: data.messages.length,
          offset: 0,
          limit: data.messages.length,
          hasMoreBefore: false
        });
        activeProjectId.value = data.projects[0]?.id ?? "";
        activeSessionId.value = data.sessions[0]?.id ?? "";
        notice.value = data.health.ok
          ? `已连接 PiAgent ${data.health.piVersion ?? ""}，数据目录：${data.health.agentDir}`
          : `PiAgent 状态：${data.health.status}`;
        await loadModels();
        if (models.value.length === 0) {
          await loadModelsConfig();
        }
        await loadRuntimeState();
        await loadSessionTree();
        await loadResources();
        await loadSkills();
        await loadTools();
        await loadConfigSummary();
        await loadPromptFiles();
        await loadTasksConfig();
      } catch (error) {
        notice.value = `初始化失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function loadProjectDetails(projectId: string) {
      if (!projectId) return;
      const filesPromise = loadProjectFiles(projectId);
      const targetSession = await loadProjectSessions(projectId, false);
      if (!isBlankSession.value) {
        await loadMessages(targetSession);
      }
      await filesPromise;
    }

    async function loadProjectFiles(projectId: string, announce = false) {
      if (!projectId) return;
      isRefreshingFiles.value = true;
      try {
        const response = await fetch(`/api/project-files?projectId=${encodeURIComponent(projectId)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { files: ProjectFile[] };
        if (activeProjectId.value === projectId) {
          projectFiles.value = data.files;
          if (announce) notice.value = "工作目录已刷新。";
        }
      } catch (error) {
        if (activeProjectId.value === projectId) {
          notice.value = `刷新工作目录失败：${error instanceof Error ? error.message : String(error)}`;
        }
      } finally {
        if (activeProjectId.value === projectId) {
          isRefreshingFiles.value = false;
        }
      }
    }

    async function loadProjectSessions(projectId: string, loadMessagesAfter = true): Promise<Session | undefined> {
      if (!projectId) return undefined;
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(projectId)}`);
      if (!response.ok) return undefined;
      const data = (await response.json()) as { sessions: Session[] };
      if (activeProjectId.value !== projectId) return undefined;
      sessions.value = data.sessions;
      if (isBlankSession.value) {
        messages.value = [];
        resetMessageWindow();
        return undefined;
      }
      if (!data.sessions.some((session) => session.id === activeSessionId.value)) {
        activeSessionId.value = data.sessions[0]?.id ?? "";
      }
      const targetSession = sessions.value.find((session) => session.id === activeSessionId.value) ?? data.sessions[0];
      if (loadMessagesAfter) {
        await loadMessages(targetSession);
      }
      return targetSession;
    }

    async function loadMessages(session?: Session) {
      const sessionPath = session?.path;
      const url = buildMessagesUrl(sessionPath, undefined, messagePageSize);
      const response = await fetch(url);
      if (!response.ok) return;
      const data = (await response.json()) as MessagePage;
      applyMessagePage(data);
      clearResolvedPendingMessages();
    }

    async function loadEarlierMessages() {
      if (isLoadingEarlierMessages.value || !hasEarlierMessages.value) return;
      isLoadingEarlierMessages.value = true;
      try {
        const sessionPath = activeSession.value.path;
        const nextLimit = Math.min(messagePageSize, messageWindowOffset.value);
        const nextOffset = Math.max(0, messageWindowOffset.value - nextLimit);
        const response = await fetch(buildMessagesUrl(sessionPath, nextOffset, nextLimit));
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = (await response.json()) as MessagePage;
        const container = messageList.value;
        const previousScrollHeight = container?.scrollHeight ?? 0;
        const previousScrollTop = container?.scrollTop ?? 0;
        isPreservingMessageScroll.value = true;
        applyMessagePage(data, "prepend");
        scrollAfterRender(() => {
          const currentContainer = messageList.value;
          if (container && currentContainer === container) {
            const heightDelta = currentContainer.scrollHeight - previousScrollHeight;
            currentContainer.scrollTo({ top: Math.max(previousScrollTop + heightDelta, 0), behavior: "instant" });
          }
          isPreservingMessageScroll.value = false;
        });
      } catch (error) {
        isPreservingMessageScroll.value = false;
        notice.value = `加载更早消息失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isLoadingEarlierMessages.value = false;
      }
    }

    function buildMessagesUrl(sessionPath: string | undefined, offset: number | undefined, limit: number) {
      const params = new URLSearchParams({ limit: String(limit) });
      if (sessionPath) params.set("sessionPath", sessionPath);
      if (offset !== undefined) params.set("offset", String(offset));
      return `/api/messages?${params.toString()}`;
    }

    function applyMessagePage(page: MessagePage, mode: "replace" | "prepend" = "replace") {
      if (mode === "prepend") {
        const existingIds = new Set(messages.value.map((message) => message.id));
        const olderMessages = page.messages.filter((message) => !existingIds.has(message.id));
        messages.value = [...olderMessages, ...messages.value];
      } else {
        messages.value = page.messages;
      }
      messageWindowTotal.value = page.total;
      messageWindowOffset.value = page.offset;
    }

    function resetMessageWindow() {
      messageWindowTotal.value = 0;
      messageWindowOffset.value = 0;
    }

    function upsertRuntimeMessage(message: ChatMessage) {
      const index = messages.value.findIndex((item) => item.id === message.id);
      if (index >= 0) {
        messages.value = messages.value.map((item) => (item.id === message.id ? message : item));
      } else {
        messages.value = [...messages.value, message];
        messageWindowTotal.value = Math.max(messageWindowTotal.value + 1, messages.value.length);
      }
      clearResolvedPendingMessages();
    }

    function appendRuntimeMessage(message: ChatMessage) {
      const index = messages.value.findIndex((item) => item.id === message.id);
      if (index >= 0) {
        messages.value = messages.value.map((item) => (item.id === message.id ? message : item));
      } else {
        messages.value = [...messages.value, message];
        messageWindowTotal.value = Math.max(messageWindowTotal.value + 1, messages.value.length);
      }
      clearResolvedPendingMessages();
    }

    function hasMatchingRealMessage(pending: ChatMessage) {
      return messages.value.some((message) => (
        message.role === pending.role &&
        normalizeMessageText(message.text) === normalizeMessageText(pending.text)
      ));
    }

    function clearResolvedPendingMessages() {
      if (pendingMessages.value.length === 0) return;
      pendingMessages.value = pendingMessages.value.filter((message) => !hasMatchingRealMessage(message));
    }

    function createPendingMessage(text: string): ChatMessage {
      return {
        id: `pending-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        text,
        time: "发送中",
        status: "pending"
      };
    }

    function createLocalUserMessage(text: string): ChatMessage {
      return {
        id: `local-user-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        role: "user",
        text,
        time: formatEventTime(Date.now())
      };
    }

    function createClientSessionId() {
      if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
      return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    }

    function failPendingMessage(id: string, error: string) {
      pendingMessages.value = pendingMessages.value.map((message) => (
        message.id === id
          ? { ...message, time: "发送失败", status: "failed", error }
          : message
      ));
    }

    function failLocalMessage(id: string, error: string) {
      messages.value = messages.value.map((message) => (
        message.id === id
          ? { ...message, time: "发送失败", status: "failed", error }
          : message
      ));
    }

    function normalizeMessageText(text: string) {
      return text.trim().replace(/\r\n/g, "\n");
    }

    function collectToolCallIds(items: ChatMessage[]) {
      const ids = new Set<string>();
      for (const message of items) {
        for (const block of message.blocks ?? []) {
          if (block.type === "toolCall" && block.toolCallId) ids.add(block.toolCallId);
        }
      }
      return ids;
    }

    function shouldShowMessage(message: ChatMessage, pairedToolCallIds = new Set<string>()) {
      if (message.role === "tool" && message.toolCallId && pairedToolCallIds.has(message.toolCallId)) return false;
      if (message.role !== "assistant") return true;
      if (message.errorMessage || message.stopReason === "error") return true;
      if ((message.blocks ?? []).some((block) => block.type === "thinking" || block.type === "toolCall")) return true;
      return message.text.trim().length > 0;
    }

    function assistantOrderedBlocks(message: ChatMessage) {
      if (message.blocks && message.blocks.length > 0) return message.blocks;
      return message.text ? [{ type: "text" as const, text: message.text }] : [];
    }

    function dispatchStream(action: StreamAction) {
      const now = Date.now();
      switch (action.type) {
        case "start":
          stopPostAgentRefreshTimer();
          resetDirectStreamText();
          streamAccumulator.value = null;
          streamTargetMessage.value = null;
          shouldRefreshAfterStream.value = false;
          updateStreamSpacerHeight();
          shouldHoldStreamScroll.value = true;
          streamState.value = { isStreaming: true, streamingMessage: null };
          streamStartedAt.value = null;
          streamStatsUpdatedAt.value = now;
          return;
        case "update":
          stopPostAgentRefreshTimer();
          if (streamStartedAt.value === null) {
            streamStartedAt.value = now;
          }
          streamTargetMessage.value = action.message;
          streamState.value = { isStreaming: true, streamingMessage: action.message };
          scheduleStreamStatsRefresh();
          return;
        case "finish_message":
          stopPostAgentRefreshTimer();
          stopStreamStatsRefresh();
          resetDirectStreamText();
          streamAccumulator.value = null;
          streamTargetMessage.value = null;
          shouldRefreshAfterStream.value = false;
          streamState.value = { isStreaming: false, streamingMessage: null };
          streamStartedAt.value = null;
          streamStatsUpdatedAt.value = now;
          return;
        case "end":
        case "reset":
          stopPostAgentRefreshTimer();
          stopStreamStatsRefresh();
          resetDirectStreamText();
          streamAccumulator.value = null;
          streamTargetMessage.value = null;
          shouldRefreshAfterStream.value = false;
          shouldHoldStreamScroll.value = false;
          streamState.value = { isStreaming: false, streamingMessage: null };
          streamStartedAt.value = null;
          streamStatsUpdatedAt.value = now;
          return;
      }
    }

    function resetDirectStreamText() {
      streamTextVisible.value = false;
      streamThinkingVisible.value = false;
      streamApproxChars.value = 0;
      directStreamApproxChars = 0;
      directStreamText = "";
      directStreamThinking = "";
      if (streamTextElement.value) {
        streamTextElement.value.textContent = "";
      }
      if (streamThinkingElement.value) {
        streamThinkingElement.value.textContent = "";
      }
    }

    function appendDirectStreamText(delta: string) {
      if (!delta) return;
      if (!streamTextVisible.value) streamTextVisible.value = true;
      directStreamText += delta;
      directStreamApproxChars += delta.length;
      if (streamTextElement.value) {
        streamTextElement.value.textContent = directStreamText;
      }
    }

    function appendDirectStreamThinking(delta: string) {
      if (!delta) return;
      if (!streamThinkingVisible.value) streamThinkingVisible.value = true;
      directStreamThinking += delta;
      directStreamApproxChars += delta.length;
      if (streamThinkingElement.value) {
        streamThinkingElement.value.textContent = directStreamThinking;
      }
    }

    function scheduleStreamStatsRefresh() {
      if (streamStatsTimer.value !== null) return;
      streamStatsTimer.value = window.setTimeout(() => {
        streamStatsTimer.value = null;
        streamApproxChars.value = directStreamApproxChars;
        streamStatsUpdatedAt.value = Date.now();
        if (isStreaming.value) scheduleStreamStatsRefresh();
      }, 300);
    }

    function stopStreamStatsRefresh() {
      if (streamStatsTimer.value === null) return;
      window.clearTimeout(streamStatsTimer.value);
      streamStatsTimer.value = null;
    }

    function bindStreamTextElement(element: unknown) {
      streamTextElement.value = element instanceof HTMLElement ? element : null;
      if (streamTextElement.value) streamTextElement.value.textContent = directStreamText;
    }

    function bindStreamThinkingElement(element: unknown) {
      streamThinkingElement.value = element instanceof HTMLElement ? element : null;
      if (streamThinkingElement.value) streamThinkingElement.value.textContent = directStreamThinking;
    }

    function schedulePostAgentRefresh() {
      if (postAgentRefreshTimer.value !== null) return;
      postAgentRefreshTimer.value = window.setTimeout(() => {
        postAgentRefreshTimer.value = null;
        if (streamTargetMessage.value) {
          appendRuntimeMessage(streamTargetMessage.value);
        }
        dispatchStream({ type: "end" });
        shouldHoldStreamScroll.value = false;
        void refreshActiveRuntime();
      }, 300);
    }

    function stopPostAgentRefreshTimer() {
      if (postAgentRefreshTimer.value === null) return;
      window.clearTimeout(postAgentRefreshTimer.value);
      postAgentRefreshTimer.value = null;
    }

    function formatStreamingSpeed(value: number | null) {
      return value === null ? "" : `${value.toFixed(1)} t/s`;
    }

    function streamSpeedClass(value: number | null) {
      if (value === null) return "";
      if (value >= 50) return "fast";
      if (value >= 30) return "good";
      if (value >= 15) return "slow";
      return "very-slow";
    }

    function phaseLabel(phase: AgentPhase) {
      if (phase?.kind === "running_tools") {
        const names = phase.tools.map((tool) => displayToolName(tool.name));
        if (names.length === 0) return "正在运行工具...";
        if (names.length === 1) return `正在运行 ${names[0]}...`;
        if (names.length <= 3) return `正在运行 ${names.join("、")}...`;
        return `正在运行 ${names.slice(0, 2).join("、")} 等 ${names.length} 个工具...`;
      }
      if (phase?.kind === "waiting_model") return "等待模型回答...";
      return "思考中...";
    }

    function displayToolName(name: string) {
      return name || "工具";
    }

    function toolResultForCall(toolCallId: string) {
      if (!toolCallId) return null;
      return messages.value.find((message) => message.role === "tool" && message.toolCallId === toolCallId) ?? null;
    }

    function toolCallPanelId(message: ChatMessage, block: ToolCallMessageBlock) {
      return `${message.id}:tool:${block.toolCallId || block.toolName}`;
    }

    function isToolCallBlockExpanded(message: ChatMessage, block: ToolCallMessageBlock) {
      return expandedToolMessageId.value === toolCallPanelId(message, block);
    }

    function toggleToolCallBlock(message: ChatMessage, block: ToolCallMessageBlock) {
      const panelId = toolCallPanelId(message, block);
      expandedToolMessageId.value = expandedToolMessageId.value === panelId ? null : panelId;
    }

    function toolCallTitle(block: ToolCallMessageBlock) {
      return block.toolName || "工具调用";
    }

    function toolCallPreview(block: ToolCallMessageBlock) {
      const input = formatToolCallInput(block);
      if (!input || input === "{}") return "无参数";
      const normalized = input.replace(/\s+/g, " ").trim();
      return normalized.length > 180 ? `${normalized.slice(0, 180)}...` : normalized;
    }

    function toolCallStatus(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (!result) return isStreaming.value ? "运行中" : "等待结果";
      return isToolMessageError(result) ? "失败" : "完成";
    }

    function toolCallResultText(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      if (result) return result.text || "无输出";
      return formatToolCallInput(block);
    }

    function isToolCallError(block: ToolCallMessageBlock) {
      const result = toolResultForCall(block.toolCallId);
      return result ? isToolMessageError(result) : false;
    }

    function formatToolCallInput(block: ToolCallMessageBlock) {
      try {
        return JSON.stringify(block.input, null, 2);
      } catch {
        return "{}";
      }
    }

    async function loadModels() {
      const response = await fetch("/api/models");
      if (!response.ok) return;
      const data = (await response.json()) as {
        models?: Array<{
          id: string;
          provider?: string;
          api?: string;
          name?: string;
          reasoning?: boolean;
          thinkingLevelMap?: unknown;
        }>;
      };
      const nextModels = (data.models ?? []).map((model) => ({
        id: `${model.provider ?? ""}:${model.id}`,
        provider: model.provider ?? "",
        modelId: model.id,
        label: `${model.provider ?? "provider"} / ${model.name ?? model.id}`,
        api: model.api ?? "",
        note: "",
        reasoning: "reasoning" in model && typeof model.reasoning === "boolean" ? model.reasoning : false,
        thinkingLevelMap: "thinkingLevelMap" in model && isThinkingLevelMap(model.thinkingLevelMap) ? model.thinkingLevelMap : {}
      }));
      models.value = nextModels;
      if (!nextModels.some((model) => model.id === activeModelId.value)) {
        activeModelId.value = nextModels[0]?.id ?? "";
      }
      if (!nextModels.some((model) => model.id === sendModelId.value)) {
        sendModelId.value = activeModelId.value || nextModels[0]?.id || "";
      }
      clampActiveThinkingLevel();
    }

    async function loadCommands() {
      const response = await fetch("/api/commands");
      if (!response.ok) return;
      const data = (await response.json()) as { commands?: SlashCommand[] };
      commands.value = data.commands ?? [];
    }

    async function loadResources() {
      if (!activeProjectId.value) return;
      const response = await fetch(`/api/resources?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { resources?: ResourceItem[] };
      resources.value = data.resources ?? [];
      resetExtensionDrafts();
    }

    async function loadSkills() {
      if (!activeProjectId.value) return;
      isLoadingSkills.value = true;
      skillError.value = "";
      try {
        const response = await fetch(`/api/skills?projectId=${encodeURIComponent(activeProjectId.value)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { skills?: SkillItem[] };
        skills.value = data.skills ?? [];
        if (!skills.value.some((skill) => skill.filePath === selectedSkillPath.value)) {
          selectedSkillPath.value = skills.value[0]?.filePath ?? "";
        }
      } catch (error) {
        skills.value = [];
        selectedSkillPath.value = "";
        skillError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isLoadingSkills.value = false;
      }
    }

    async function loadTools() {
      const response = await fetch("/api/tools");
      if (!response.ok) return;
      const data = (await response.json()) as { tools?: ToolEntry[] };
      tools.value = data.tools ?? [];
    }

    async function loadConfigSummary() {
      if (!activeProjectId.value) return;
      const response = await fetch(`/api/config-summary?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!response.ok) return;
      configSummary.value = (await response.json()) as ConfigSummary;
    }

    async function loadPromptFiles() {
      if (!activeProjectId.value) return;
      const response = await fetch(`/api/prompt-files?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (!response.ok) return;
      const data = (await response.json()) as { files?: PromptFile[] };
      promptFiles.value = data.files ?? [];
    }

    async function loadTasksConfig() {
      if (!activeProjectId.value) return;
      isLoadingPlan.value = true;
      planError.value = "";
      try {
        const response = await fetch(`/api/tasks-config?projectId=${encodeURIComponent(activeProjectId.value)}`);
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as TasksConfig;
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        if (
          (selectedPlanTaskId.value === "heartbeat" || selectedPlanTaskId.value === "dream") &&
          !data.tasks.some((task) => task.id === selectedPlanTaskId.value)
        ) {
          selectedPlanTaskId.value = "heartbeat";
        }
      } catch (error) {
        tasksConfig.value = null;
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isLoadingPlan.value = false;
      }
    }

    async function saveTasksConfig() {
      if (!activeProjectId.value) return;
      isSavingPlan.value = true;
      planError.value = "";
      planSaveStatus.value = "";
      try {
        const normalized = normalizePlanForm(planForm.value);
        const payload: PlanSavePayload = { ...normalized, dream: { ...normalized.dream } };
        if (!isDreamPromptEditorOpen.value) delete payload.dream.prompt;
        const response = await fetch("/api/tasks-config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            ...payload
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as TasksConfig;
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        await Promise.all([loadResources(), loadCommands(), loadTools(), loadRuntimeState()]);
        planSaveStatus.value = "已保存并重载";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        planSaveStatus.value = "保存失败";
      } finally {
        isSavingPlan.value = false;
      }
    }

    async function resetDreamPrompt() {
      if (!activeProjectId.value) return;
      isSavingPlan.value = true;
      planError.value = "";
      planSaveStatus.value = "";
      try {
        const response = await fetch("/api/tasks-config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            dream: { resetPrompt: true }
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as TasksConfig;
        tasksConfig.value = data;
        planForm.value = createPlanForm(data);
        isDreamPromptEditorOpen.value = false;
        await Promise.all([loadResources(), loadCommands(), loadTools(), loadRuntimeState()]);
        planSaveStatus.value = "梦境提示词已恢复默认";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        planSaveStatus.value = "恢复失败";
      } finally {
        isSavingPlan.value = false;
      }
    }

    function taskToDraft(task: TaskItem): TaskDraft {
      const mode: TaskDraftMode = task.kind === "reminder" ? "reminder" : task.kind === "agent" ? "agent" : "todo";
      return {
        source: "rules",
        originalText: task.title || task.id,
        title: task.title || task.id,
        mode,
        scheduleKind: task.scheduleKind,
        onceAt: task.onceAt,
        everyMs: task.intervalMs,
        firstDelayMs: task.firstDelayMs,
        schedulePreset: task.schedulePreset,
        cronExpr: task.scheduleCronExpr,
        cronTz: task.scheduleCronTz,
        delivery: task.delivery,
        prompt: task.prompt || task.title || task.id,
        confidence: "high",
        notes: []
      };
    }

    function normalizeTaskDraftForForm(draft: TaskDraft, fallbackTitle: string): TaskDraft {
      const title = draft.title.trim() || fallbackTitle.trim();
      const mode: TaskDraftMode = draft.mode === "reminder" ? "reminder" : "agent";
      return {
        ...draft,
        title,
        mode,
        scheduleKind: normalizeTaskScheduleKind(draft.scheduleKind),
        onceAt: draft.onceAt || "",
        everyMs: draft.everyMs,
        firstDelayMs: draft.firstDelayMs,
        schedulePreset: draft.schedulePreset,
        cronExpr: draft.cronExpr,
        cronTz: draft.cronTz,
        delivery: normalizeTaskDelivery(draft.delivery, mode),
        prompt: title,
        notes: draft.notes
      };
    }

    function prepareTaskDraftForSave(draft: TaskDraft): TaskDraft {
      const title = draft.title.trim();
      const mode = draft.mode;
      return {
        ...draft,
        title,
        originalText: draft.originalText || title,
        scheduleKind: mode === "todo" ? "none" : normalizeTaskScheduleKind(draft.scheduleKind),
        onceAt: draft.scheduleKind === "once" ? draft.onceAt : "",
        everyMs: draft.scheduleKind === "interval" ? draft.everyMs : null,
        firstDelayMs: draft.scheduleKind === "interval" ? draft.firstDelayMs : null,
        schedulePreset: draft.scheduleKind === "preset" ? draft.schedulePreset : "",
        cronExpr: draft.scheduleKind === "cron" ? draft.cronExpr.trim() : "",
        cronTz: draft.scheduleKind === "cron" ? draft.cronTz.trim() : "",
        delivery: normalizeTaskDelivery(draft.delivery, mode),
        prompt: mode === "agent" ? title : ""
      };
    }

    function normalizeTaskDelivery(value: unknown, mode: TaskDraftMode): TaskDelivery {
      if (mode === "todo") return "none";
      if (mode === "reminder") return "current-session";
      if (value === "current-session" || value === "new-session") return value;
      return "headless";
    }

    async function createUserTask() {
      const text = newTaskText.value.trim();
      if (!activeProjectId.value || !text) return;
      taskMutationId.value = "create";
      planError.value = "";
      try {
        const response = await fetch("/api/tasks/todo", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, text })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        tasksConfig.value = (await response.json()) as TasksConfig;
        newTaskText.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function createTaskDraftFromTask(task: TaskItem) {
      if (!activeProjectId.value || task.builtIn) return;
      if (isExecutableTask(task)) {
        taskDraftTargetId.value = task.id;
        taskDraft.value = taskToDraft(task);
        normalizeTaskDraftSchedule();
        return;
      }
      taskMutationId.value = task.id;
      taskDraftTargetId.value = task.id;
      planError.value = "";
      try {
        const response = await fetch("/api/tasks/draft", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, text: task.title || task.id })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { draft: TaskDraft };
        taskDraft.value = normalizeTaskDraftForForm(data.draft, task.title || task.id);
        normalizeTaskDraftSchedule();
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
        taskDraftTargetId.value = "";
      } finally {
        taskMutationId.value = "";
      }
    }

    async function confirmTaskDraft() {
      if (!activeProjectId.value || !taskDraft.value) return;
      taskMutationId.value = "confirm";
      planError.value = "";
      try {
        const hasTarget = Boolean(taskDraftTargetId.value);
        const draft = prepareTaskDraftForSave(taskDraft.value);
        const response = await fetch("/api/tasks", {
          method: hasTarget ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            taskId: taskDraftTargetId.value,
            draft
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        tasksConfig.value = (await response.json()) as TasksConfig;
        newTaskText.value = "";
        taskDraft.value = null;
        taskDraftTargetId.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    function cancelTaskDraft() {
      taskDraft.value = null;
      taskDraftTargetId.value = "";
    }

    async function setUserTaskCompleted(task: TaskItem, completed: boolean) {
      await patchUserTask(task, { completed });
    }

    function setUserTaskCompletedFromEvent(task: TaskItem, event: Event) {
      const input = event.target as HTMLInputElement | null;
      void setUserTaskCompleted(task, Boolean(input?.checked));
    }

    function startTaskTitleEdit(task: TaskItem) {
      if (task.builtIn) return;
      editingTaskId.value = task.id;
      taskTitleDraft.value = task.title || task.id;
    }

    function cancelTaskTitleEdit() {
      editingTaskId.value = "";
      taskTitleDraft.value = "";
    }

    async function saveTaskTitleEdit(task: TaskItem) {
      const title = taskTitleDraft.value.trim();
      if (!title) return;
      await patchUserTask(task, { title });
      cancelTaskTitleEdit();
    }

    function startDeleteUserTask(task: TaskItem) {
      if (task.builtIn) return;
      deletingTaskId.value = task.id;
    }

    function cancelDeleteUserTask() {
      deletingTaskId.value = "";
    }

    async function confirmDeleteUserTask(task: TaskItem) {
      if (!activeProjectId.value || task.builtIn) return;
      taskMutationId.value = task.id;
      planError.value = "";
      try {
        const response = await fetch("/api/tasks", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, taskId: task.id })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        tasksConfig.value = (await response.json()) as TasksConfig;
        if (deletingTaskId.value === task.id) deletingTaskId.value = "";
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function patchUserTask(task: TaskItem, patch: Record<string, unknown>) {
      if (!activeProjectId.value || task.builtIn) return;
      taskMutationId.value = task.id;
      planError.value = "";
      try {
        const response = await fetch("/api/tasks", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId: activeProjectId.value, taskId: task.id, ...patch })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        tasksConfig.value = (await response.json()) as TasksConfig;
      } catch (error) {
        planError.value = error instanceof Error ? error.message : String(error);
      } finally {
        taskMutationId.value = "";
      }
    }

    async function loadModelsConfig() {
      const response = await fetch("/api/models-config");
      if (!response.ok) return;
      const data = (await response.json()) as ModelsConfigResponse;
      modelsConfig.value = data;
      const provider = data.providers.find((item) => item.name === selectedProviderName.value) ?? data.providers[0];
      if (provider) {
        selectProviderConfig(provider);
        return;
      }
      if (!selectedProviderName.value) {
        resetProviderDraft();
      }
    }

    function resetProviderDraft() {
      selectedProviderName.value = "";
      providerNameOriginal.value = "";
      providerNameDraft.value = "";
      providerDisplayNameDraft.value = "";
      providerBaseUrl.value = "";
      providerApiKey.value = "";
      providerApiType.value = "openai-completions";
      providerAuthHeader.value = false;
      providerDisableDeveloperRole.value = false;
      modelDrafts.value = [createModelDraft()];
      selectedModelIndex.value = null;
      resetFetchedProviderModels();
      modelTestResult.value = null;
      modelSaveStatus.value = "";
    }

    function selectProviderConfig(provider: ModelConfigProvider) {
      selectedProviderName.value = provider.name;
      providerNameOriginal.value = provider.name;
      providerNameDraft.value = provider.name;
      providerDisplayNameDraft.value = provider.displayName;
      providerBaseUrl.value = provider.baseUrl;
      providerApiKey.value = provider.apiKey;
      providerApiType.value = provider.api || "openai-completions";
      providerAuthHeader.value = provider.authHeader;
      providerDisableDeveloperRole.value = !provider.supportsDeveloperRole;
      modelDrafts.value = provider.models.length > 0
        ? provider.models.map((model) => createModelDraft(model))
        : [createModelDraft()];
      selectedModelIndex.value = null;
      resetFetchedProviderModels();
      modelTestResult.value = null;
      modelSaveStatus.value = "";
    }

    async function loadRuntimeState(): Promise<AgentState | null> {
      const [stateResponse, statsResponse] = await Promise.all([
        fetch("/api/state"),
        fetch("/api/session-stats")
      ]);
      let runtimeState: AgentState | null = null;
      if (stateResponse.ok) {
        const data = (await stateResponse.json()) as AgentState;
        runtimeState = data;
        agentState.value = data;
        systemPrompt.value = typeof data.systemPrompt === "string" ? data.systemPrompt : null;
        isStreaming.value = data.isStreaming;
        isCompacting.value = data.isCompacting;
        if (isThinkingLevelId(data.thinkingLevel)) {
          activeThinkingLevel.value = data.thinkingLevel;
        }
        if (data.model?.id) {
          const model = models.value.find((item) => item.provider === data.model?.provider && item.modelId === data.model?.id);
          if (model) {
            activeModelId.value = model.id;
            sendModelId.value = model.id;
          }
        }
        clampActiveThinkingLevel();
        clampSendThinkingLevel();
      }
      if (statsResponse.ok) {
        sessionStats.value = (await statsResponse.json()) as SessionStats;
      }
      return runtimeState;
    }

    async function loadSessionTree() {
      if (isBlankSession.value) {
        sessionTree.value = [];
        activeLeafId.value = null;
        systemPrompt.value = null;
        return;
      }

      const response = await fetch("/api/session-tree");
      if (!response.ok) {
        sessionTree.value = [];
        activeLeafId.value = null;
        systemPrompt.value = agentState.value?.systemPrompt ?? null;
        return;
      }

      const data = (await response.json()) as { tree?: SessionTreeNode[]; leafId?: string | null; systemPrompt?: string };
      sessionTree.value = data.tree ?? [];
      activeLeafId.value = typeof data.leafId === "string" ? data.leafId : null;
      systemPrompt.value = typeof data.systemPrompt === "string" ? data.systemPrompt : null;
    }

    function connectEvents() {
      if (eventSource.value) return;
      const source = new EventSource(apiUrl("/api/events"));
      eventSource.value = source;
      source.addEventListener("piagent", (event) => {
        handlePiAgentEvent(event);
      });
      source.addEventListener("error", () => {
        notice.value = "PiAgent 事件通道已断开，正在等待浏览器重连。";
      });
    }

    function handlePiAgentEvent(event: Event) {
      const messageEvent = event as MessageEvent<string>;
      let data: RuntimeEventPayload = {};
      try {
        data = JSON.parse(messageEvent.data) as RuntimeEventPayload;
      } catch {
        scheduleRuntimeRefresh();
        return;
      }

      switch (data.type) {
        case "agent_start":
          isStreaming.value = true;
          agentPhase.value = { kind: "waiting_model" };
          dispatchStream({ type: "start" });
          break;
        case "agent_end":
          isStreaming.value = false;
          agentPhase.value = null;
          shouldRefreshAfterStream.value = true;
          if (streamTargetMessage.value) {
            appendRuntimeMessage(streamTargetMessage.value);
          }
          dispatchStream({ type: "end" });
          scheduleMessagesBottomScroll("smooth");
          void refreshActiveRuntime();
          break;
        case "message_start": {
          const normalized = normalizeEventMessage(data.message, "streaming-message");
          streamAccumulator.value = normalized?.role === "user" ? null : normalized;
          if (streamAccumulator.value) {
            isStreaming.value = true;
            resetDirectStreamText();
            dispatchStream({ type: "update", message: streamAccumulator.value });
            agentPhase.value = null;
          }
          break;
        }
        case "message_update": {
          const assistantEvent = data.assistantMessageEvent as { type?: string; delta?: unknown } | undefined;
          if (assistantEvent?.type === "text_delta") {
            appendDirectStreamText(typeof assistantEvent.delta === "string" ? assistantEvent.delta : "");
            isStreaming.value = true;
            agentPhase.value = null;
            break;
          } else if (assistantEvent?.type === "thinking_delta") {
            appendDirectStreamThinking(typeof assistantEvent.delta === "string" ? assistantEvent.delta : "");
            isStreaming.value = true;
            agentPhase.value = null;
            break;
          }
          const normalized = normalizeStreamEventMessage(
            data.message,
            data.assistantMessageEvent,
            streamAccumulator.value,
            "streaming-message"
          );
          if (!normalized || normalized.role === "user") break;
          streamAccumulator.value = normalized;
          isStreaming.value = true;
          dispatchStream({ type: "update", message: streamAccumulator.value });
          agentPhase.value = null;
          break;
        }
        case "message_end": {
          const completed = normalizeEventMessage(data.message, `stream-${Date.now()}`);
          if (completed && completed.role !== "user") {
            appendRuntimeMessage(completed);
          }
          streamAccumulator.value = null;
          dispatchStream({ type: "finish_message" });
          agentPhase.value = { kind: "waiting_model" };
          break;
        }
        case "tool_execution_start": {
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${Date.now()}`;
          const toolName = typeof data.toolName === "string" ? data.toolName : "工具";
          const currentTools = agentPhase.value?.kind === "running_tools" ? [...agentPhase.value.tools] : [];
          if (!currentTools.some((tool) => tool.id === toolCallId)) {
            currentTools.push({ id: toolCallId, name: toolName });
          }
          agentPhase.value = { kind: "running_tools", tools: currentTools };
          break;
        }
        case "tool_execution_update": {
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : `tool-${Date.now()}`;
          const toolName = typeof data.toolName === "string" ? data.toolName : "tool";
          const currentTools = agentPhase.value?.kind === "running_tools" ? [...agentPhase.value.tools] : [];
          if (!currentTools.some((tool) => tool.id === toolCallId)) {
            currentTools.push({ id: toolCallId, name: toolName });
          }
          agentPhase.value = { kind: "running_tools", tools: currentTools };
          break;
        }
        case "tool_execution_end": {
          const toolCallId = typeof data.toolCallId === "string" ? data.toolCallId : "";
          if (agentPhase.value?.kind !== "running_tools") break;
          const currentTools = agentPhase.value.tools.filter((tool) => tool.id !== toolCallId);
          agentPhase.value = currentTools.length > 0 ? { kind: "running_tools", tools: currentTools } : { kind: "waiting_model" };
          break;
        }
        case "auto_retry_start":
          break;
        case "auto_retry_end":
          break;
        case "compaction_start":
        case "auto_compaction_start":
          isCompacting.value = true;
          clearCompactError();
          setCompactStatus("正在总结...", "working");
          notice.value = "正在总结会话...";
          break;
        case "compaction_end":
        case "auto_compaction_end":
          isCompacting.value = false;
          if (typeof data.errorMessage === "string" && data.errorMessage.trim()) {
            showCompactError(data.errorMessage);
            setCompactStatus("总结失败", "error");
            notice.value = `总结失败：${data.errorMessage}`;
          } else if (data.aborted) {
            setCompactStatus("已停止总结", "success", true);
            notice.value = "已停止总结。";
          } else {
            clearCompactError();
            setCompactStatus("已总结", "success", true);
            notice.value = "已总结会话。";
            void refreshActiveRuntime();
          }
          break;
      }
    }

    function scheduleRuntimeRefresh() {
      if (refreshTimer.value !== null) return;
      refreshTimer.value = window.setTimeout(() => {
        refreshTimer.value = null;
        void refreshActiveRuntime();
      }, 350);
    }

    async function refreshActiveRuntime() {
      await loadRuntimeState();
      if (isBlankSession.value) {
        messages.value = [];
        resetMessageWindow();
      } else {
        await loadMessages(activeSession.value.path ? activeSession.value : undefined);
      }
      await loadSessionTree();
      if (activeProjectId.value) {
        const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(activeProjectId.value)}`);
        if (response.ok) {
          const data = (await response.json()) as { sessions: Session[] };
          sessions.value = data.sessions;
          if (!isBlankSession.value && !sessions.value.some((session) => session.id === activeSessionId.value)) {
            activeSessionId.value = sessions.value[0]?.id ?? "";
          }
        }
      }
    }

    async function syncSessionListToRuntime() {
      const state = await loadRuntimeState();
      if (state?.sessionId) {
        activeSessionId.value = state.sessionId;
      }
      await loadProjectDetails(activeProjectId.value);
      if (state?.sessionId) {
        activeSessionId.value = state.sessionId;
        await loadMessages(sessions.value.find((session) => session.id === state.sessionId));
      }
      await loadSessionTree();
    }

    async function selectRuntimeSession(sessionId: string, sessionFile?: string) {
      isBlankSession.value = false;
      blankSessionId.value = "";
      await loadRuntimeState();
      const response = await fetch(`/api/sessions?projectId=${encodeURIComponent(activeProjectId.value)}`);
      if (response.ok) {
        const data = (await response.json()) as { sessions: Session[] };
        sessions.value = data.sessions;
      }

      const targetSession =
        sessions.value.find((session) => session.id === sessionId) ??
        (sessionFile ? sessions.value.find((session) => session.path?.toLowerCase() === sessionFile.toLowerCase()) : undefined);
      activeSessionId.value = targetSession?.id ?? sessionId;
      await loadMessages(targetSession);
      await loadSessionTree();
    }

    async function selectProject(projectId: string) {
      activeProjectId.value = projectId;
      isBlankSession.value = false;
      blankSessionId.value = "";
      pendingMessages.value = [];
      projectFiles.value = [];
      sessions.value = [];
      messages.value = [];
      resetMessageWindow();
      expandedProjectFilePaths.value = {};
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      editingProjectId.value = null;
      notice.value = "正在切换项目...";
      try {
        const response = await fetch("/api/active-project", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const filesPromise = loadProjectFiles(projectId);
        const targetSession = await loadProjectSessions(projectId, false);
        await Promise.all([
          refreshHealth(),
          loadResources(),
          loadSkills(),
          loadTools(),
          loadConfigSummary(),
          loadPromptFiles(),
          loadRuntimeState(),
          loadSessionTree(),
          filesPromise,
          targetSession && !isBlankSession.value ? loadMessages(targetSession) : Promise.resolve()
        ]);
        notice.value = "已切换项目。";
      } catch (error) {
        notice.value = `切换项目失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function toggleProjectMenu() {
      isProjectMenuOpen.value = !isProjectMenuOpen.value;
      if (!isProjectMenuOpen.value) isCustomProjectOpen.value = false;
    }

    async function openDefaultProject() {
      isCustomProjectOpen.value = true;
      customProjectMode.value = "default";
      editingProjectId.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
      isCreatingDefaultProject.value = true;
      notice.value = "正在生成默认工作目录...";
      try {
        const response = await fetch("/api/default-cwd", { method: "POST" });
        const data = (await response.json()) as { cwd?: string; error?: string };
        if (!response.ok || !data.cwd) {
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        customProjectPath.value = data.cwd;
        notice.value = "已生成默认工作目录，填写助手名称后添加。";
      } catch (error) {
        customProjectError.value = `生成默认目录失败：${error instanceof Error ? error.message : String(error)}`;
        notice.value = customProjectError.value;
      } finally {
        isCreatingDefaultProject.value = false;
        void nextTick(() => {
          customProjectInput.value?.focus();
          customProjectInput.value?.select();
        });
      }
    }

    async function refreshProjectFiles() {
      if (!activeProjectId.value) return;
      if (isRefreshingFiles.value) return;
      await loadProjectFiles(activeProjectId.value, true);
    }

    function openCustomProject() {
      isCustomProjectOpen.value = true;
      customProjectMode.value = "custom";
      editingProjectId.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
      void nextTick(() => {
        customProjectInput.value?.focus();
      });
    }

    function cancelCustomProject() {
      isCustomProjectOpen.value = false;
      customProjectMode.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      customProjectError.value = "";
    }

    async function applyCustomProject() {
      const name = newProjectName.value.trim();
      const path = customProjectPath.value.trim();
      customProjectError.value = "";
      if (!name) {
        customProjectError.value = "先填写助手名称。";
        notice.value = customProjectError.value;
        return;
      }
      if (!path) {
        customProjectError.value = "先填写工作目录。";
        notice.value = customProjectError.value;
        return;
      }

      const validateResponse = await fetch("/api/cwd/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd: path })
      });
      const validateData = (await validateResponse.json()) as { cwd?: string; error?: string };
      if (!validateResponse.ok || !validateData.cwd) {
        customProjectError.value = validateData.error ?? "目录校验失败。";
        notice.value = customProjectError.value;
        return;
      }

      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: validateData.cwd, name })
      });
      if (!response.ok) {
        customProjectError.value = "添加助手失败。";
        notice.value = customProjectError.value;
        return;
      }
      const data = (await response.json()) as { project: Project };
      projects.value = [data.project, ...projects.value.filter((project) => project.id !== data.project.id)];
      activeProjectId.value = data.project.id;
      expandedProjectFilePaths.value = {};
      isProjectMenuOpen.value = false;
      isCustomProjectOpen.value = false;
      customProjectMode.value = null;
      newProjectName.value = "";
      customProjectPath.value = "";
      const switchResponse = await fetch("/api/active-project", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId: data.project.id })
      });
      if (!switchResponse.ok) {
        notice.value = "项目已添加，但切换 PiAgent cwd 失败。";
        return;
      }
      await loadProjectDetails(data.project.id);
      await loadResources();
      await loadSkills();
      await loadTools();
      await loadConfigSummary();
      await loadPromptFiles();
      await loadRuntimeState();
      await loadSessionTree();
      notice.value = "已添加并切换助手。";
    }

    function startRenameProject(project: Project) {
      editingProjectId.value = project.id;
      isCustomProjectOpen.value = false;
      projectNameDraft.value = project.name;
      void nextTick(() => {
        const input = document.querySelector<HTMLInputElement>(".project-rename-input");
        input?.focus();
        input?.select();
      });
    }

    function cancelRenameProject() {
      editingProjectId.value = null;
      projectNameDraft.value = "";
    }

    function handlePointerDown(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;

      if (editingProjectId.value && !target.closest(".project-rename-input")) {
        void applyRenameProject();
      }

      if (renamingSessionId.value && !target.closest(".session-rename-input")) {
        void applyRenameSession();
      }

      if (!target.closest(".composer-popover-anchor")) {
        isModelDropdownOpen.value = false;
        isThinkingDropdownOpen.value = false;
        isToolPresetOpen.value = false;
      }
    }

    function startColumnResize(kind: "sidebar" | "right", event: PointerEvent) {
      event.preventDefault();
      activeColumnResize.value = kind;
      window.addEventListener("pointermove", handleColumnResize);
      window.addEventListener("pointerup", stopColumnResize, { once: true });
      document.body.classList.add("is-resizing-columns");
    }

    function handleColumnResize(event: PointerEvent) {
      const workspace = document.querySelector<HTMLElement>(".workspace");
      if (!workspace || activeColumnResize.value === null) return;

      const rect = workspace.getBoundingClientRect();
      if (activeColumnResize.value === "sidebar") {
        sidebarWidth.value = clampNumber(event.clientX - rect.left, 220, 420);
        window.localStorage.setItem("piagentui.sidebarWidth", String(sidebarWidth.value));
        return;
      }

      rightPanelWidth.value = clampNumber(rect.right - event.clientX, 240, 520);
      window.localStorage.setItem("piagentui.rightPanelWidth", String(rightPanelWidth.value));
    }

    function stopColumnResize() {
      activeColumnResize.value = null;
      window.removeEventListener("pointermove", handleColumnResize);
      document.body.classList.remove("is-resizing-columns");
    }

    async function applyRenameProject() {
      const projectId = editingProjectId.value;
      const name = projectNameDraft.value.trim();
      if (!projectId || !name) {
        cancelRenameProject();
        return;
      }

      editingProjectId.value = null;
      projectNameDraft.value = "";
      const response = await fetch("/api/project-name", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId, name })
      });
      if (response.ok) {
        const data = (await response.json()) as { projects: Project[] };
        projects.value = data.projects;
        if (projectId === activeProjectId.value) {
          await loadPromptFiles();
          await loadConfigSummary();
          await loadRuntimeState();
        }
        notice.value = "已改名项目助手。";
        return;
      }
      notice.value = "改名失败。";
    }

    function addManualModel() {
      modelDrafts.value = [...modelDrafts.value, createModelDraft()];
      selectedModelIndex.value = modelDrafts.value.length - 1;
      modelTestResult.value = null;
    }

    function removeManualModel(index: number) {
      modelDrafts.value = modelDrafts.value.filter((_, itemIndex) => itemIndex !== index);
      if (modelDrafts.value.length === 0) addManualModel();
      selectedModelIndex.value = modelDrafts.value.length > 0 ? Math.min(index, modelDrafts.value.length - 1) : null;
      modelTestResult.value = null;
    }

    function selectModelDraft(index: number) {
      selectedModelIndex.value = index;
      modelTestResult.value = null;
    }

    function selectProviderSettings() {
      selectedModelIndex.value = null;
      modelTestResult.value = null;
    }

    function toggleProviderCollapsed(providerName: string) {
      collapsedProviders.value = {
        ...collapsedProviders.value,
        [providerName]: !collapsedProviders.value[providerName]
      };
    }

    function toggleModelImageInput(model: ModelConfigModel) {
      model.input = model.input.includes("image") ? model.input.filter((item) => item !== "image") : [...model.input, "image"];
      if (!model.input.includes("text")) model.input = ["text", ...model.input];
    }

    function toggleModelDeveloperRoleCompat(model: ModelConfigModel, event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      model.developerRoleMode = target.checked ? "unsupported" : "inherit";
    }

    async function fetchProviderModels() {
      notice.value = "正在从供应商拉取模型...";
      isFetchingProviderModels.value = true;
      try {
        const response = await fetch("/api/models-config/fetch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseUrl: providerBaseUrl.value, apiKey: providerApiKey.value })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { models?: string[] };
        const modelIds = data.models ?? [];
        fetchedProviderModelIds.value = modelIds;
        selectedFetchedModelIds.value = createFetchedModelSelection(modelIds);
        hasFetchedProviderModels.value = true;
        selectedModelIndex.value = null;
        notice.value = `拉取成功，供应商返回 ${modelIds.length} 个模型。`;
      } catch (error) {
        notice.value = `拉取模型失败：${error instanceof Error ? error.message : String(error)}`;
      } finally {
        isFetchingProviderModels.value = false;
      }
    }

    async function testSelectedModel() {
      const model = selectedModelDraft.value;
      if (!model?.id.trim()) {
        modelTestResult.value = { ok: false, message: "先选择或填写模型 ID" };
        return;
      }
      const key = `${providerNameDraft.value}:${model.id}`;
      testingModelKey.value = key;
      modelTestResult.value = null;
      notice.value = `正在测试模型：${model.id}`;
      try {
        const response = await fetch("/api/models-config/test", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            baseUrl: model.baseUrl.trim() || providerBaseUrl.value,
            apiKey: providerApiKey.value,
            modelId: model.id
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { ok: boolean; message: string; latencyMs?: number; status?: number };
        modelTestResult.value = data;
        notice.value = data.ok ? `模型测试通过：${model.id}` : `模型测试失败：${data.message}`;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        modelTestResult.value = { ok: false, message };
        notice.value = `模型测试失败：${message}`;
      } finally {
        if (testingModelKey.value === key) testingModelKey.value = "";
      }
    }

    async function saveModelProvider() {
      notice.value = "正在保存模型配置并重载 PiAgent...";
      modelSaveStatus.value = "正在保存并重载...";
      try {
        const response = await fetch("/api/models-config/provider", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            originalName: providerNameOriginal.value || undefined,
            name: providerNameDraft.value,
            displayName: providerDisplayNameDraft.value,
            baseUrl: providerBaseUrl.value,
            api: providerApiType.value,
            apiKey: providerApiKey.value,
            authHeader: providerAuthHeader.value,
            supportsDeveloperRole: !providerDisableDeveloperRole.value,
            models: buildModelsForSave()
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { config?: ModelsConfigResponse };
        if (data.config) modelsConfig.value = data.config;
        selectedProviderName.value = providerNameDraft.value.trim();
        providerNameOriginal.value = selectedProviderName.value;
        const savedProvider = data.config?.providers.find((provider) => provider.name === selectedProviderName.value);
        if (savedProvider) {
          modelDrafts.value = savedProvider.models.length > 0
            ? savedProvider.models.map((model) => createModelDraft(model))
            : [createModelDraft()];
        }
        resetFetchedProviderModels();
        try {
          await refreshModelStateAfterSave();
          notice.value = "模型配置已保存并重载。";
          modelSaveStatus.value = "已保存并重载。";
        } catch (reloadError) {
          const message = reloadError instanceof Error ? reloadError.message : String(reloadError);
          notice.value = `模型配置已保存，但状态刷新失败：${message}。手动刷新即可。`;
          modelSaveStatus.value = `已保存，状态刷新失败：${message}`;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        notice.value = `保存模型失败：${message}`;
        modelSaveStatus.value = `保存失败：${message}`;
      }
    }

    async function refreshModelStateAfterSave() {
      let lastError: unknown = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          await loadModels();
          await loadRuntimeState();
          await loadConfigSummary();
          return;
        } catch (error) {
          lastError = error;
          await wait(400);
        }
      }
      throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }

    function wait(ms: number) {
      return new Promise<void>((resolve) => {
        window.setTimeout(resolve, ms);
      });
    }

    async function selectSession(sessionId: string) {
      isBlankSession.value = false;
      blankSessionId.value = "";
      activeSessionId.value = sessionId;
      pendingMessages.value = [];
      renamingSessionId.value = null;
      deletingSessionId.value = null;
      const session = sessions.value.find((item) => item.id === sessionId);
      if (!session) return;
      if (session.path) {
        const response = await fetch("/api/switch-session", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionPath: session.path })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          notice.value = `切换会话失败：${data.error ?? `HTTP ${response.status}`}`;
          return;
        }
      }
      await loadMessages(session);
      await loadRuntimeState();
      await loadSessionTree();
      notice.value = "已切换会话。";
    }

    function startRenameSession(session: Session) {
      renamingSessionId.value = session.id;
      deletingSessionId.value = null;
      sessionNameDraft.value = session.title;
      void nextTick(() => {
        const input = document.querySelector<HTMLInputElement>(".session-rename-input");
        input?.focus();
        input?.select();
      });
    }

    function cancelRenameSession() {
      renamingSessionId.value = null;
      sessionNameDraft.value = "";
    }

    async function applyRenameSession() {
      const sessionId = renamingSessionId.value;
      const name = sessionNameDraft.value.trim();
      if (!sessionId || !name) {
        cancelRenameSession();
        return;
      }

      renamingSessionId.value = null;
      sessionNameDraft.value = "";
      const session = sessions.value.find((item) => item.id === sessionId);
      try {
        if (sessionId !== activeSessionId.value) {
          if (!session?.path) throw new Error("这个会话还没有可切换的会话文件。");
          const switchResponse = await fetch("/api/switch-session", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ sessionPath: session.path })
          });
          if (!switchResponse.ok) {
            const data = (await switchResponse.json()) as { error?: string };
            throw new Error(data.error ?? `HTTP ${switchResponse.status}`);
          }
          activeSessionId.value = sessionId;
          await loadMessages(session);
          await loadRuntimeState();
          await loadSessionTree();
        }

        const response = await fetch("/api/session-name", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }

        sessions.value = sessions.value.map((item) => (item.id === sessionId ? { ...item, title: name } : item));
        notice.value = "已改名会话。";
      } catch (error) {
        renamingSessionId.value = sessionId;
        sessionNameDraft.value = name;
        notice.value = `会话改名失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function startDeleteSession(sessionId: string) {
      deletingSessionId.value = sessionId;
      renamingSessionId.value = null;
    }

    function cancelDeleteSession() {
      deletingSessionId.value = null;
    }

    async function confirmDeleteSession(sessionId: string) {
      const session = sessions.value.find((item) => item.id === sessionId);
      if (!session?.path) {
        notice.value = "这个会话还没有可归档的文件。";
        deletingSessionId.value = null;
        return;
      }
      const response = await fetch("/api/archive-session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionPath: session.path })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `归档会话失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      sessions.value = sessions.value.filter((item) => item.id !== sessionId);
      deletingSessionId.value = null;
      if (activeSessionId.value === sessionId) {
        activeSessionId.value = visibleSessions.value[0]?.id ?? sessions.value[0]?.id ?? "";
        await loadMessages(sessions.value.find((item) => item.id === activeSessionId.value));
      }
      notice.value = "会话已移到 sessions-trash。";
    }

    function toggleSidebar() {
      isSidebarVisible.value = !isSidebarVisible.value;
      notice.value = isSidebarVisible.value ? "已显示侧边栏。" : "已隐藏侧边栏。";
    }

    function toggleRightPanel() {
      isRightPanelVisible.value = !isRightPanelVisible.value;
      notice.value = isRightPanelVisible.value ? "已显示右侧栏。" : "已隐藏右侧栏。";
    }

    function toggleTheme() {
      isDarkMode.value = !isDarkMode.value;
      notice.value = isDarkMode.value ? "已切换深色模式。" : "已切换浅色模式。";
    }

    function toggleTopPanel(panel: TopPanelKey) {
      activeTopPanel.value = activeTopPanel.value === panel ? null : panel;
      if (activeTopPanel.value === "branches") {
        void loadSessionTree();
        notice.value = "已打开分支面板。";
      } else if (activeTopPanel.value === "system") {
        void loadSessionTree();
        notice.value = "已打开提示词面板。";
      }
    }

    async function exportHtml() {
      activeTopPanel.value = null;
      if (isBlankSession.value) {
        notice.value = "空白草稿还没有可导出的会话。";
        return;
      }
      notice.value = "正在导出 HTML...";
      try {
        const response = await fetch("/api/export-html", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({})
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const blob = await response.blob();
        downloadBlob(blob, readDownloadFileName(response.headers.get("Content-Disposition")));
        notice.value = "已导出 HTML。";
      } catch (error) {
        notice.value = `导出失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function openDialog(dialog: Exclude<DialogKey, null>) {
      activeDialog.value = dialog;
      if (dialog === "fork") {
        void loadForkMessages();
      } else if (dialog === "skillManager") {
        void loadResources();
        void loadSkills();
        void loadConfigSummary();
      } else if (dialog === "modelManager") {
        void loadConfigSummary();
        void loadModelsConfig();
        void nextTick(() => {
          if (models.value.length === 0 || providerApiKey.value.startsWith("$")) {
            apiKeyInput.value?.focus();
            apiKeyInput.value?.select();
          }
        });
      } else if (dialog === "settings") {
        selectedPlanTaskId.value = "custom";
        void refreshSettingsData();
        void loadTasksConfig();
      }
    }

    function closeDialog() {
      if (activeDialog.value === "skillManager") {
        resetExtensionDrafts();
      }
      activeDialog.value = null;
    }

    async function refreshSettingsData() {
      await Promise.all([
        refreshHealth(),
        loadConfigSummary(),
        loadResources(),
        loadPromptFiles(),
        loadTasksConfig(),
        loadRuntimeState()
      ]);
    }

    function createNewSession() {
      isBlankSession.value = true;
      blankSessionId.value = createClientSessionId();
      activeSessionId.value = blankSessionId.value;
      messages.value = [];
      resetMessageWindow();
      pendingMessages.value = [];
      dispatchStream({ type: "reset" });
      sessionTree.value = [];
      activeLeafId.value = null;
      systemPrompt.value = null;
      closeDialog();
      notice.value = "已准备空白会话，发送第一条消息后创建。";
      void focusDraftInput();
    }

    async function ensureRuntimeSessionForPrompt() {
      if (!isBlankSession.value) return;

      notice.value = "正在创建空白会话...";
      const response = await fetch("/api/new-session", { method: "POST" });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        throw new Error(data.error ?? `HTTP ${response.status}`);
      }
      const data = (await response.json()) as { cancelled?: boolean; sessionId?: string; sessionFile?: string };
      if (data.cancelled) throw new Error("空白会话创建已取消");

      isBlankSession.value = false;
      blankSessionId.value = "";
      if (data.sessionId) {
        activeSessionId.value = data.sessionId;
      }
    }

    async function loadForkMessages() {
      const response = await fetch("/api/fork-messages");
      if (!response.ok) {
        forkMessages.value = [];
        return;
      }
      const data = (await response.json()) as { messages?: ForkMessage[] };
      forkMessages.value = data.messages ?? [];
    }

    async function forkFromMessage(entryId: string) {
      notice.value = "正在创建子会话...";
      try {
        const response = await fetch("/api/fork", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as {
          cancelled?: boolean;
          newSessionId?: string;
          sessionId?: string;
          sessionFile?: string;
        };
        if (data.cancelled) {
          notice.value = "子会话已取消。";
          return;
        }
        const newSessionId = data.newSessionId ?? data.sessionId;
        if (!newSessionId) throw new Error("PiAgent 没有返回子会话 ID");
        closeDialog();
        await selectRuntimeSession(newSessionId, data.sessionFile);
        notice.value = "已从这里创建子会话。";
      } catch (error) {
        notice.value = `创建子会话失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function formatStat(value: number) {
      if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
      if (value >= 10_000) return `${Math.round(value / 1000)}k`;
      if (value >= 1000) return `${(value / 1000).toFixed(1)}k`;
      return String(value);
    }

    function formatContextPercent(value: number | undefined) {
      if (value === undefined || Number.isNaN(value)) return "0%";
      return `${Math.round(value)}%`;
    }

    async function cloneSession() {
      notice.value = "正在克隆当前会话...";
      try {
        const response = await fetch("/api/clone-session", { method: "POST" });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        closeDialog();
        await loadProjectDetails(activeProjectId.value);
        await loadRuntimeState();
        await loadSessionTree();
        notice.value = "已克隆当前会话。";
      } catch (error) {
        notice.value = `克隆失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function compactSession() {
      if (isCompacting.value) {
        await abortCompaction();
        return;
      }
      isCompacting.value = true;
      clearCompactError();
      setCompactStatus("正在总结...", "working");
      notice.value = "正在总结会话...";
      try {
        const response = await fetch("/api/compact", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({})
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        closeDialog();
        await refreshActiveRuntime();
        setCompactStatus("已总结", "success", true);
        notice.value = "已总结会话。";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("总结失败", "error");
        notice.value = `总结失败：${message}`;
      } finally {
        isCompacting.value = false;
      }
    }

    async function abortCompaction() {
      try {
        const response = await fetch("/api/abort-compaction", { method: "POST" });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        isCompacting.value = false;
        setCompactStatus("已停止总结", "success", true);
        notice.value = "已停止总结。";
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        showCompactError(message);
        setCompactStatus("停止总结失败", "error");
        notice.value = `停止总结失败：${message}`;
      }
    }

    function setCompactStatus(text: string, kind: "working" | "success" | "error", autoClear = false) {
      if (compactStatusTimer.value !== null) {
        window.clearTimeout(compactStatusTimer.value);
        compactStatusTimer.value = null;
      }
      compactStatus.value = text;
      compactStatusKind.value = kind;
      if (autoClear) {
        compactStatusTimer.value = window.setTimeout(() => {
          compactStatus.value = "";
          compactStatusTimer.value = null;
        }, 3000);
      }
    }

    function showCompactError(message: string) {
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
        compactErrorTimer.value = null;
      }
      compactError.value = message;
      compactErrorTimer.value = window.setTimeout(() => {
        compactError.value = "";
        compactErrorTimer.value = null;
      }, 3000);
    }

    function clearCompactError() {
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
        compactErrorTimer.value = null;
      }
      compactError.value = "";
    }

    async function applyModelInline() {
      const model = sendModel.value;
      if (!model.provider || !model.modelId) {
        notice.value = "当前没有可切换的模型。";
        return;
      }
      notice.value = `正在切换模型：${model.label}`;
      const response = await fetch("/api/model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: model.provider, modelId: model.modelId })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `模型切换失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      activeModelId.value = sendModelId.value;
      await loadRuntimeState();
      notice.value = `模型已切换为 ${model.label}。`;
    }

    async function applyThinkingInline(level: SendThinkingLevelId = sendThinkingLevel.value) {
      sendThinkingLevel.value = level;
      if (level === "auto") {
        isThinkingDropdownOpen.value = false;
        notice.value = "推理等级将沿用 PiAgent 当前设置。";
        return;
      }
      activeThinkingLevel.value = level;
      notice.value = `正在切换思考等级：${thinkingLabel.value}`;
      const response = await fetch("/api/thinking", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ level })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `思考等级切换失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      isThinkingDropdownOpen.value = false;
      notice.value = `思考等级已切到“${thinkingLabel.value}”。`;
    }

    async function setAutoCompaction(enabled: boolean) {
      const response = await fetch("/api/auto-compaction", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `自动总结设置失败：${data.error ?? `HTTP ${response.status}`}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = enabled ? "已开启自动总结。" : "已关闭自动总结。";
    }

    async function setAutoRetry(enabled: boolean) {
      const response = await fetch("/api/auto-retry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `自动重试设置失败：${data.error ?? `HTTP ${response.status}`}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = enabled ? "已开启自动重试。" : "已关闭自动重试。";
    }

    async function abortRetry() {
      const response = await fetch("/api/abort-retry", { method: "POST" });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `取消重试失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      await loadRuntimeState();
      notice.value = "已取消当前自动重试。";
    }

    async function setQueueMode(kind: "steering" | "followUp", mode: "all" | "one-at-a-time") {
      const response = await fetch(kind === "steering" ? "/api/steering-mode" : "/api/follow-up-mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `队列模式设置失败：${data.error ?? `HTTP ${response.status}`}`;
        await loadRuntimeState();
        return;
      }
      await loadRuntimeState();
      notice.value = "队列模式已更新。";
    }

    function handleAutoCompactionChange(event: Event) {
      const target = event.target;
      if (target instanceof HTMLInputElement) {
        void setAutoCompaction(target.checked);
      }
    }

    function handleQueueModeChange(kind: "steering" | "followUp", event: Event) {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement)) return;
      const value = target.value;
      if (value === "all" || value === "one-at-a-time") {
        void setQueueMode(kind, value);
      }
    }

    async function copyMessage(message: ChatMessage) {
      await navigator.clipboard.writeText(messageDisplayText(message));
      notice.value = "已复制消息。";
    }

    async function editFromMessage(message: ChatMessage) {
      const targetId = previousAssistantMessageId(message);
      if (!targetId) {
        draft.value = message.text;
        notice.value = "这条消息不能分支，已放回输入框。";
        await focusDraftInput();
        return;
      }
      notice.value = "正在回到这条消息...";
      try {
        const response = await fetch("/api/navigate-tree", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { cancelled?: boolean; editorText?: string };
        if (data.cancelled) {
          notice.value = "编辑已取消。";
          return;
        }
        draft.value = data.editorText || message.text;
        pendingMessages.value = [];
        await syncSessionListToRuntime();
        await loadSessionTree();
        await focusDraftInput();
        notice.value = "已回到这条消息之前，内容已放回输入框。";
      } catch (error) {
        draft.value = message.text;
        await focusDraftInput();
        notice.value = `从这里编辑失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    async function focusDraftInput() {
      await nextTick();
      resizeDraftInput();
      draftInput.value?.focus();
    }

    function canEditFromMessage(message: ChatMessage) {
      return previousAssistantMessageId(message) !== null;
    }

    async function selectBranchLeaf(leafId: string) {
      if (leafId === activeLeafId.value) {
        activeTopPanel.value = null;
        return;
      }
      notice.value = "正在切换分支...";
      try {
        const response = await fetch("/api/navigate-tree", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetId: leafId })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { cancelled?: boolean };
        if (data.cancelled) {
          notice.value = "分支切换已取消。";
          return;
        }
        activeTopPanel.value = null;
        pendingMessages.value = [];
        await refreshActiveRuntime();
        notice.value = "已切换分支。";
      } catch (error) {
        notice.value = `切换分支失败：${error instanceof Error ? error.message : String(error)}`;
      }
    }

    function canForkFromMessage(message: ChatMessage) {
      if (isStreaming.value) return false;
      if (message.role !== "user") return false;
      if (!message.id || message.id.startsWith("pending-")) return false;
      const index = messages.value.findIndex((item) => item.id === message.id);
      return index > 0;
    }

    function hasSessionChildren(session: Session) {
      return sessions.value.some((item) => item.parentSessionId === session.id);
    }

    function toggleSessionCollapsed(sessionId: string) {
      collapsedSessionIds.value = {
        ...collapsedSessionIds.value,
        [sessionId]: !collapsedSessionIds.value[sessionId]
      };
    }

    function previousAssistantMessageId(message: ChatMessage) {
      if (isStreaming.value || message.role !== "user" || !message.id || message.id.startsWith("pending-")) return null;
      const index = messages.value.findIndex((item) => item.id === message.id);
      if (index <= 0) return null;
      const previous = messages.value[index - 1];
      return previous?.role === "assistant" ? previous.id : null;
    }

    function shouldShowAssistantFooter(message: ChatMessage) {
      return message.role === "assistant" && (message.usage !== undefined || shouldShowAssistantTime(message) || message.text.trim().length > 0);
    }

    function shouldShowAssistantUsage(message: ChatMessage) {
      return message.usage !== undefined && !(message.id === lastVisibleMessageId.value && isStreaming.value);
    }

    function shouldShowAssistantTime(message: ChatMessage) {
      if (!message.time) return false;
      const index = visibleMessages.value.findIndex((item) => item.id === message.id);
      if (index < 0) return true;
      for (let nextIndex = index + 1; nextIndex < visibleMessages.value.length; nextIndex++) {
        const next = visibleMessages.value[nextIndex];
        if (!next) continue;
        if (next.role === "user") break;
        if (next.role === "assistant") return false;
      }
      if (message.id === lastVisibleMessageId.value && isStreaming.value) return false;
      return true;
    }

    function toggleToolMessage(message: ChatMessage) {
      expandedToolMessageId.value = expandedToolMessageId.value === message.id ? null : message.id;
    }

    function isToolMessageError(message: ChatMessage) {
      if (message.status === "failed") return true;
      if (typeof message.isError === "boolean") return message.isError;
      const text = message.text.toLowerCase();
      return (
        /exit code[:：]\s*[1-9]/i.test(message.text) ||
        text.includes("traceback") ||
        text.includes("exception") ||
        text.includes("failed") ||
        text.includes("failure") ||
        text.includes("error:") ||
        text.includes("错误") ||
        text.includes("失败") ||
        text.includes("异常") ||
        text.includes("报错")
      );
    }

    function toolMessagePreview(message: ChatMessage) {
      const firstLine = message.text.split(/\r?\n/).find((line) => line.trim());
      if (!firstLine) return "无输出";
      return firstLine.length > 180 ? `${firstLine.slice(0, 180)}...` : firstLine;
    }

    function toolMessageStatus(message: ChatMessage) {
      return isToolMessageError(message) ? "执行失败" : "完成";
    }

    function toolMessageTitle(message: ChatMessage) {
      return message.toolName ? `工具：${message.toolName}` : "工具执行";
    }

    function isAssistantMessageError(message: ChatMessage) {
      return message.role === "assistant" && (message.stopReason === "error" || !!message.errorMessage);
    }

    function assistantMetaLabel(message: ChatMessage) {
      if (message.provider && message.model) return `${message.provider} / ${message.model}`;
      if (message.model) return message.model;
      return activeModel.value.label;
    }

    function systemMetaLabel(message: ChatMessage) {
      if (isCompactMarker(message)) return "总结";
      return "提示词";
    }

    function isCompactMarker(message: ChatMessage) {
      return message.role === "system" && (message.id.startsWith("local-compact-") || message.id.startsWith("compaction-"));
    }

    function compactMarkerText(message: ChatMessage) {
      const text = message.text
        .replace(/^已在这里(?:自动)?总结上下文，?/, "")
        .replace(/。$/, "")
        .trim();
      return text || "上下文已压缩";
    }

    function formatUsage(usage: ChatMessageUsage) {
      const total = usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
      const parts = [`${formatStat(total)} tokens`];
      if (usage.input > 0) parts.push(`输入 ${formatStat(usage.input)}`);
      if (usage.output > 0) parts.push(`输出 ${formatStat(usage.output)}`);
      if (usage.cacheRead > 0) parts.push(`缓存读 ${formatStat(usage.cacheRead)}`);
      if (usage.cacheWrite > 0) parts.push(`缓存写 ${formatStat(usage.cacheWrite)}`);
      return parts.join(" · ");
    }

    function assistantErrorTitle(message: ChatMessage) {
      if (message.errorMessage?.toLowerCase().includes("upstream")) return "上游错误";
      return "模型错误";
    }

    function messageDisplayText(message: ChatMessage) {
      return message.text || message.errorMessage || message.error || "";
    }

    function openCommandDialog() {
      isCommandDropdownOpen.value = true;
      updateCommandQueryFromDraft();
      highlightedCommandIndex.value = 0;
      void loadCommands();
    }

    function toggleCommandDropdown() {
      isCommandDropdownOpen.value = !isCommandDropdownOpen.value;
      if (isCommandDropdownOpen.value) {
        isModelDropdownOpen.value = false;
        isThinkingDropdownOpen.value = false;
        isToolPresetOpen.value = false;
        updateCommandQueryFromDraft();
        highlightedCommandIndex.value = 0;
        void loadCommands();
      }
    }

    function insertCommand(command: SlashCommand) {
      applyCommandText(`/${command.name} `);
      activeDialog.value = null;
      isCommandDropdownOpen.value = false;
      void nextTick(() => {
        resizeDraftInput();
        draftInput.value?.focus();
      });
    }

    async function selectCommandSuggestion(suggestion: CommandSuggestion) {
      if (suggestion.kind === "piagent") {
        insertCommand(suggestion.command);
        return;
      }
      await runBuiltinCommand(suggestion.id);
    }

    function updateCommandQueryFromDraft() {
      const input = draftInput.value;
      const cursor = input?.selectionStart ?? draft.value.length;
      const textBeforeCursor = draft.value.slice(0, cursor);
      const currentLine = textBeforeCursor.slice(textBeforeCursor.lastIndexOf("\n") + 1);
      if (!currentLine.startsWith("/") || currentLine.includes(" ")) {
        commandQuery.value = "";
        return;
      }
      commandQuery.value = currentLine.slice(1);
    }

    function shouldShowCommandAutocomplete() {
      const input = draftInput.value;
      const cursor = input?.selectionStart ?? draft.value.length;
      const textBeforeCursor = draft.value.slice(0, cursor);
      const currentLine = textBeforeCursor.slice(textBeforeCursor.lastIndexOf("\n") + 1);
      return currentLine.startsWith("/") && !currentLine.includes(" ");
    }

    function applyCommandText(commandText: string) {
      const input = draftInput.value;
      const cursor = input?.selectionStart ?? draft.value.length;
      const beforeCursor = draft.value.slice(0, cursor);
      const afterCursor = draft.value.slice(input?.selectionEnd ?? cursor);
      const lineStart = beforeCursor.lastIndexOf("\n") + 1;
      const currentLine = beforeCursor.slice(lineStart);
      const beforeLine = beforeCursor.slice(0, lineStart);
      const replacement = currentLine.startsWith("/") && !currentLine.includes(" ")
        ? commandText
        : `${draft.value.trimEnd() ? "\n" : ""}${commandText}`;
      const nextValue = currentLine.startsWith("/") && !currentLine.includes(" ")
        ? `${beforeLine}${replacement}${afterCursor}`
        : `${draft.value.trimEnd()}${replacement}`;
      const nextCursor = currentLine.startsWith("/") && !currentLine.includes(" ")
        ? beforeLine.length + replacement.length
        : nextValue.length;
      draft.value = nextValue;
      void nextTick(() => {
        resizeDraftInput();
        draftInput.value?.focus();
        draftInput.value?.setSelectionRange(nextCursor, nextCursor);
      });
    }

    async function runBuiltinCommand(commandId: BuiltinCommandId) {
      isCommandDropdownOpen.value = false;
      if (commandId === "slash") {
        applyCommandText("/");
        await focusDraftInput();
        return;
      }
      if (commandId === "referencePreview") {
        if (!previewResource.value) {
          notice.value = "右侧没有打开文件。";
          return;
        }
        referencePreviewResource();
        return;
      }
      if (commandId === "skills") {
        openDialog("skillManager");
        return;
      }
      if (commandId === "systemPrompt") {
        toggleTopPanel("system");
        return;
      }
      if (commandId === "exportHtml") {
        await exportHtml();
        return;
      }
      await compactSession();
    }

    function appendLocalSystemMessage(text: string) {
      const message: ChatMessage = {
        id: `local-compact-${Date.now()}`,
        role: "system",
        text,
        time: formatDisplayTime(new Date())
      };
      messages.value = [...messages.value, message];
    }

    function referencePreviewResource() {
      const preview = previewResource.value;
      if (!preview) return;
      const prefix = draft.value.trimEnd() ? "\n" : "";
      draft.value = `${draft.value.trimEnd()}${prefix}@${preview.path}`;
      notice.value = `已引用 ${preview.name}。`;
      void focusDraftInput();
    }

    function openFilePicker(accept?: string) {
      if (fileInput.value) {
        fileInput.value.accept = accept ?? "";
      }
      fileInput.value?.click();
    }

    async function handleAttachmentChange(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.files) return;
      const files = Array.from(input.files);
      input.value = "";
      await processAttachmentFiles(files);
    }

    async function processAttachmentFiles(files: File[]) {
      if (files.length === 0) return;
      for (const file of files) {
        const contentBase64 = await readFileAsBase64(file);
        const response = await fetch("/api/upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: file.name, contentBase64, mimeType: file.type })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          notice.value = `附件上传失败：${data.error ?? `HTTP ${response.status}`}`;
          return;
        }
        const data = (await response.json()) as { name: string; path: string; mimeType: string; contentBase64: string };
        attachments.value = [
          ...attachments.value,
          { id: `${Date.now()}-${file.name}`, name: data.name, path: data.path, mimeType: data.mimeType, contentBase64: data.contentBase64 }
        ];
      }
      notice.value = `已添加 ${files.length} 个附件。`;
    }

    function handleAttachmentPaste(event: ClipboardEvent) {
      const items = Array.from(event.clipboardData?.items ?? []);
      const files = items
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (files.length === 0) return;
      event.preventDefault();
      void processAttachmentFiles(files);
    }

    function removeAttachment(id: string) {
      attachments.value = attachments.value.filter((attachment) => attachment.id !== id);
    }

    function readDraftValue() {
      const inputValue = draftInput.value?.value;
      if (typeof inputValue === "string" && inputValue !== draft.value) {
        draft.value = inputValue;
      }
      return draft.value;
    }

    function buildPromptMessage() {
      const message = readDraftValue().trim();
      if (!message && attachments.value.length === 0) return "";
      if (attachments.value.length === 0) return message;
      const attachmentLines = attachments.value
        .filter((attachment) => !attachment.mimeType.startsWith("image/"))
        .map((attachment) => `@${attachment.path}`);
      if (attachmentLines.length === 0) return message || "请查看随消息附带的图片。";
      return `${message}${message ? "\n\n" : ""}${attachmentLines.join("\n")}`;
    }

    function buildPromptImages() {
      const images = attachments.value
        .filter((attachment) => attachment.mimeType.startsWith("image/"))
        .map((attachment) => ({
          type: "image" as const,
          data: attachment.contentBase64,
          mimeType: attachment.mimeType
        }));
      return images.length > 0 ? images : undefined;
    }

    function isProjectFileExpanded(file: ProjectFile) {
      return expandedProjectFilePaths.value[file.path] ?? file.depth < 1;
    }

    function toggleProjectFile(file: ProjectFile) {
      if (file.type !== "folder") return;
      expandedProjectFilePaths.value = {
        ...expandedProjectFilePaths.value,
        [file.path]: !isProjectFileExpanded(file)
      };
    }

    function handleProjectFileClick(file: ProjectFile) {
      if (file.type === "folder") {
        toggleProjectFile(file);
        return;
      }
      void previewProjectFile(file);
    }

    function getProjectFileFullPath(file: ProjectFile) {
      const separator = activeProject.value.path.includes("/") ? "/" : "\\";
      return `${activeProject.value.path.replace(/[\\/]+$/, "")}${separator}${file.path}`;
    }

    function referenceProjectFile(file: ProjectFile) {
      const prefix = draft.value.trimEnd() ? "\n" : "";
      draft.value = `${draft.value.trimEnd()}${prefix}@${getProjectFileFullPath(file)}`;
      notice.value = `已引用 ${file.name}。`;
      void nextTick(() => {
        resizeDraftInput();
        draftInput.value?.focus();
      });
    }

    async function previewProjectFile(file: ProjectFile) {
      if (file.type === "folder") {
        toggleProjectFile(file);
        return;
      }
      const response = await fetch(`/api/file-preview?projectId=${encodeURIComponent(activeProjectId.value)}&path=${encodeURIComponent(file.path)}`);
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `预览失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      const data = (await response.json()) as FilePreview;
      previewResource.value = data;
      previewMode.value = data.language === "markdown" || data.kind === "docx" ? "preview" : "source";
      previewWrapLines.value = true;
      if (!isRightPanelVisible.value) isRightPanelVisible.value = true;
      notice.value = `已打开 ${file.name}。`;
    }

    function closePreviewResource() {
      previewResource.value = null;
      isRightPanelVisible.value = false;
    }

    function previewResourceMeta(preview: FilePreview) {
      const parts = [preview.language, formatBytes(preview.size)].filter(Boolean);
      if (preview.kind === "text") parts.splice(1, 0, `${previewLineCount.value} 行`);
      if (preview.truncated) parts.push("已截断");
      return parts.join(" · ");
    }

    function projectRelativePreviewPath(preview: FilePreview) {
      const projectPath = activeProject.value.path.replace(/[\\/]+$/, "");
      if (!preview.path.toLowerCase().startsWith(projectPath.toLowerCase())) return preview.path;
      return preview.path.slice(projectPath.length).replace(/^[/\\]+/, "");
    }

    function togglePreviewWrapLines() {
      previewWrapLines.value = !previewWrapLines.value;
    }

    async function applyToolPreset(presetId: Exclude<ToolPresetId, "custom">) {
      const preset = toolPresetOptions.find((item) => item.id === presetId);
      if (!preset) return;
      const availableNames = new Set(tools.value.map((tool) => tool.name));
      const toolNames = preset.tools.filter((name) => availableNames.has(name));
      const response = await fetch("/api/tools", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toolNames })
      });
      if (!response.ok) {
        const data = (await response.json()) as { error?: string };
        notice.value = `工具预设设置失败：${data.error ?? `HTTP ${response.status}`}`;
        return;
      }
      const data = (await response.json()) as { tools?: ToolEntry[] };
      tools.value = data.tools ?? tools.value.map((tool) => ({ ...tool, active: toolNames.includes(tool.name) }));
      isToolPresetOpen.value = false;
      notice.value = `工具预设已切换为：${preset.label}。`;
    }

    async function toggleSkillModelInvocation(skill: SkillItem) {
      skillTogglePath.value = skill.filePath;
      skillError.value = "";
      const nextDisabled = !skill.disableModelInvocation;
      try {
        const response = await fetch("/api/skills", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ filePath: skill.filePath, disableModelInvocation: nextDisabled })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        skills.value = skills.value.map((item) =>
          item.filePath === skill.filePath ? { ...item, disableModelInvocation: nextDisabled } : item
        );
        notice.value = nextDisabled ? "已从模型提示词隐藏该 Skill。" : "已允许模型自动看到该 Skill。";
      } catch (error) {
        skillError.value = error instanceof Error ? error.message : String(error);
      } finally {
        skillTogglePath.value = "";
      }
    }

    async function searchSkills() {
      const query = skillSearchQuery.value.trim();
      if (!query) return;
      isSearchingSkills.value = true;
      skillSearchError.value = "";
      skillSearchResults.value = [];
      try {
        const response = await fetch("/api/skills/search", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query, limit: 30 })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { results?: Array<{ package: string; installs: string; url: string }> };
        skillSearchResults.value = data.results ?? [];
        if (skillSearchResults.value.length === 0) skillSearchError.value = "没有搜到匹配的 Skill。";
      } catch (error) {
        skillSearchError.value = error instanceof Error ? error.message : String(error);
      } finally {
        isSearchingSkills.value = false;
      }
    }

    async function installSkillPackage(result: { package: string }) {
      installingSkillPackage.value = result.package;
      skillSearchError.value = "";
      try {
        const response = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: result.package, scope: skillInstallScope.value, projectId: activeProjectId.value })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        skillAddMode.value = false;
        skillPluginMode.value = false;
        await loadSkills();
        notice.value = `已安装 Skill：${result.package}`;
      } catch (error) {
        skillSearchError.value = error instanceof Error ? error.message : String(error);
      } finally {
        installingSkillPackage.value = "";
      }
    }

    function resetExtensionDrafts() {
      const next: Record<string, ExtensionDraft> = {};
      for (const resource of extensionResources.value) {
        next[resource.path] = {
          globalEnabled: resource.globalEnabled ?? false,
          projectEnabled: resource.projectEnabled ?? false
        };
      }
      extensionDrafts.value = next;
      extensionSaveStatus.value = "";
    }

    function extensionDraft(resource: ResourceItem): ExtensionDraft {
      return extensionDrafts.value[resource.path] ?? {
        globalEnabled: resource.globalEnabled ?? false,
        projectEnabled: resource.projectEnabled ?? false
      };
    }

    function extensionDraftChanged(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      return draft.globalEnabled !== (resource.globalEnabled ?? false) ||
        draft.projectEnabled !== (resource.projectEnabled ?? false);
    }

    function extensionGlobalEnabled(resource: ResourceItem) {
      return extensionDraft(resource).globalEnabled;
    }

    function extensionProjectEnabled(resource: ResourceItem) {
      return extensionDraft(resource).projectEnabled;
    }

    function toggleExtensionResource(resource: ResourceItem, targetScope: "global" | "project") {
      extensionError.value = "";
      extensionSaveStatus.value = "";
      const draft = extensionDraft(resource);
      extensionDrafts.value = {
        ...extensionDrafts.value,
        [resource.path]: {
          ...draft,
          [targetScope === "global" ? "globalEnabled" : "projectEnabled"]:
            targetScope === "global" ? !draft.globalEnabled : !draft.projectEnabled
        }
      };
    }

    async function saveExtensionChanges() {
      if (!activeProjectId.value || !hasExtensionDraftChanges.value) return;
      isSavingExtensions.value = true;
      extensionTogglePath.value = "";
      extensionError.value = "";
      extensionSaveStatus.value = "";
      try {
        const changes = extensionResources.value.flatMap((resource) => {
          const draft = extensionDraft(resource);
          const result: Array<{ path: string; enabled: boolean; targetScope: "global" | "project" }> = [];
          if (draft.globalEnabled !== (resource.globalEnabled ?? false)) {
            result.push({ path: resource.path, enabled: draft.globalEnabled, targetScope: "global" });
          }
          if (draft.projectEnabled !== (resource.projectEnabled ?? false)) {
            result.push({ path: resource.path, enabled: draft.projectEnabled, targetScope: "project" });
          }
          return result;
        });
        if (changes.length === 0) return;
        const response = await fetch("/api/extensions", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectId: activeProjectId.value,
            changes
          })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        const data = (await response.json()) as { resources?: ResourceItem[] };
        resources.value = data.resources ?? [];
        resetExtensionDrafts();
        await Promise.all([loadSkills(), loadTools(), loadRuntimeState()]);
        extensionSaveStatus.value = "已保存并重载";
        notice.value = "插件设置已保存并重载。";
      } catch (error) {
        extensionError.value = error instanceof Error ? error.message : String(error);
        extensionSaveStatus.value = "保存失败";
      } finally {
        isSavingExtensions.value = false;
      }
    }

    function skillSourceLabel(skill: SkillItem) {
      if (skill.sourceInfo.scope === "project") return "项目";
      if (skill.sourceInfo.scope === "user") return "全局";
      if (skill.sourceInfo.scope === "builtin") return "内置";
      return "路径";
    }

    function resourceScopeLabel(scope: ResourceItem["scope"]) {
      if (scope === "project") return "项目";
      if (scope === "global") return "全局";
      return "内置";
    }

    function extensionStatusLabel(resource: ResourceItem) {
      const draft = extensionDraft(resource);
      const prefix = extensionDraftChanged(resource) ? "待保存：" : "";
      if (draft.projectEnabled) return `${prefix}${resource.enabled ? "本项目启用" : "本项目启用，未加载"}`;
      if (draft.globalEnabled) return `${prefix}${resource.enabled ? "已全局加载，本项目未启用" : "全局启用，未加载"}`;
      return `${prefix}${resource.enabled ? "已加载" : "未加载"}`;
    }

    function shortPath(path: string) {
      const projectPath = activeProject.value.path.replace(/[\\/]+$/, "");
      if (path.toLowerCase().startsWith(`${projectPath.toLowerCase()}\\`)) {
        return `.${path.slice(projectPath.length)}`;
      }
      const agentPath = configSummary.value?.agentDir.replace(/[\\/]+$/, "");
      if (agentPath && path.toLowerCase().startsWith(`${agentPath.toLowerCase()}\\`)) {
        return `~/.pi/agent${path.slice(agentPath.length)}`;
      }
      return path;
    }

    function resizeDraftInput() {
      const textarea = draftInput.value;
      if (!textarea) return;

      textarea.style.height = "auto";
      const maxHeight = Math.max(120, Math.round(window.innerHeight * 0.32));
      const nextHeight = Math.min(textarea.scrollHeight, maxHeight);
      textarea.style.height = `${nextHeight}px`;
      textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
    }

    function handleDraftInput() {
      resizeDraftInput();
      if (shouldShowCommandAutocomplete()) {
        updateCommandQueryFromDraft();
        isCommandDropdownOpen.value = true;
        isModelDropdownOpen.value = false;
        isThinkingDropdownOpen.value = false;
        isToolPresetOpen.value = false;
        highlightedCommandIndex.value = 0;
        void loadCommands();
        return;
      }
      if (isCommandDropdownOpen.value) {
        isCommandDropdownOpen.value = false;
      }
    }

    function handleDraftCompositionStart() {
      isDraftComposing.value = true;
    }

    function handleDraftCompositionEnd() {
      isDraftComposing.value = false;
      lastDraftCompositionEndAt.value = Date.now();
    }

    function handleDraftKeydown(event: KeyboardEvent) {
      if (isCommandDropdownOpen.value) {
        if (event.key === "ArrowDown") {
          event.preventDefault();
          highlightedCommandIndex.value = commandSuggestions.value.length === 0
            ? 0
            : (highlightedCommandIndex.value + 1) % commandSuggestions.value.length;
          return;
        }
        if (event.key === "ArrowUp") {
          event.preventDefault();
          highlightedCommandIndex.value = commandSuggestions.value.length === 0
            ? 0
            : (highlightedCommandIndex.value - 1 + commandSuggestions.value.length) % commandSuggestions.value.length;
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          isCommandDropdownOpen.value = false;
          return;
        }
        if (event.key === "Tab") {
          event.preventDefault();
          const suggestion = commandSuggestions.value[highlightedCommandIndex.value];
          if (suggestion) void selectCommandSuggestion(suggestion);
          return;
        }
        if (event.key === "Enter" && !event.shiftKey) {
          const suggestion = commandSuggestions.value[highlightedCommandIndex.value];
          if (suggestion && shouldShowCommandAutocomplete()) {
            event.preventDefault();
            void selectCommandSuggestion(suggestion);
            return;
          }
        }
      }
      if (event.key !== "Enter" || event.shiftKey) return;
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || isDraftComposing.value || event.keyCode === 229) return;
      if (Date.now() - lastDraftCompositionEndAt.value < 80) return;
      event.preventDefault();
      if (isStreaming.value) {
        void sendSteer();
        return;
      }
      void submitPrompt();
    }

    async function sendSteer() {
      const message = buildPromptMessage();
      if (!message) return;
      const images = buildPromptImages();
      const wasStreaming = isStreaming.value;
      if (!wasStreaming && !ensureModelReady()) return;
      if (!wasStreaming) {
        try {
          await ensureRuntimeSessionForPrompt();
        } catch (error) {
          notice.value = `创建会话失败：${error instanceof Error ? error.message : String(error)}`;
          return;
        }
      }
      const pendingMessage = createPendingMessage(message);
      pendingMessage.time = "引导中";
      pendingMessages.value = [...pendingMessages.value, pendingMessage];
      draft.value = "";
      attachments.value = [];
      notice.value = "正在发送引导...";
      try {
        const response = await fetch(wasStreaming ? "/api/steer" : "/api/prompt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(wasStreaming ? { message, images } : { message, images, streamingBehavior: "steer" })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        notice.value = "已发送引导。";
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        notice.value = `引导失败：${errorMessage}`;
      }
    }

    async function sendFollowUp() {
      const message = buildPromptMessage();
      if (!message) return;
      const images = buildPromptImages();
      const pendingMessage = createPendingMessage(message);
      pendingMessage.time = "跟进排队";
      pendingMessages.value = [...pendingMessages.value, pendingMessage];
      draft.value = "";
      attachments.value = [];
      notice.value = "正在发送跟进...";
      try {
        const response = await fetch(isStreaming.value ? "/api/follow-up" : "/api/prompt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(isStreaming.value ? { message, images } : { message, images, streamingBehavior: "followUp" })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        notice.value = "已发送跟进。";
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        failPendingMessage(pendingMessage.id, errorMessage);
        notice.value = `跟进失败：${errorMessage}`;
      }
    }

    function stopGeneration() {
      isStreaming.value = false;
      shouldHoldStreamScroll.value = false;
      notice.value = "正在停止生成...";
      void fetch("/api/abort", { method: "POST" }).finally(() => {
        void refreshActiveRuntime();
        notice.value = "已停止生成。";
      });
    }

    async function submitPrompt() {
      if (isStreaming.value) {
        await sendSteer();
        return;
      }
      const message = buildPromptMessage();
      if (!message) return;
      if (!ensureModelReady()) return;
      const pendingAttachments = [...attachments.value];
      const images = buildPromptImages();
      const localUserMessage = createLocalUserMessage(message);
      appendRuntimeMessage(localUserMessage);
      draft.value = "";
      attachments.value = [];
      isStreaming.value = true;
      agentPhase.value = { kind: "waiting_model" };
      dispatchStream({ type: "start" });
      scheduleUserMessageTopScroll(localUserMessage.id);
      try {
        await ensureRuntimeSessionForPrompt();
      } catch (error) {
        isStreaming.value = false;
        shouldHoldStreamScroll.value = false;
        agentPhase.value = null;
        dispatchStream({ type: "end" });
        const errorMessage = error instanceof Error ? error.message : String(error);
        failLocalMessage(localUserMessage.id, errorMessage);
        if (!draft.value) {
          draft.value = message;
          attachments.value = pendingAttachments;
        }
        notice.value = `创建会话失败：${errorMessage}`;
        return;
      }
      try {
        const response = await fetch("/api/prompt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, images })
        });
        if (!response.ok) {
          const data = (await response.json()) as { error?: string };
          throw new Error(data.error ?? `HTTP ${response.status}`);
        }
        notice.value = `已发送，模型：${sendModel.value.label || "未配置"}`;
      } catch (error) {
        isStreaming.value = false;
        shouldHoldStreamScroll.value = false;
        agentPhase.value = null;
        dispatchStream({ type: "end" });
        const errorMessage = error instanceof Error ? error.message : String(error);
        failLocalMessage(localUserMessage.id, errorMessage);
        notice.value = `发送失败：${errorMessage}`;
      }
    }

    function ensureModelReady() {
      if (sendModel.value.provider && sendModel.value.modelId) return true;
      notice.value = modelSetupHint.value || "当前没有可用模型，先在“模型”里保存可用配置。";
      openDialog("modelManager");
      return false;
    }

    watch(draft, () => {
      void nextTick(resizeDraftInput);
    });

    watch(sendModelId, () => {
      clampActiveThinkingLevel();
      clampSendThinkingLevel();
    });

    watch(
      () => visibleMessages.value.length,
      () => {
        if (isPreservingMessageScroll.value) return;
        void nextTick(syncMessageScroll);
      }
    );

    function syncMessageScroll() {
      if (visibleMessages.value.length === 0) return;
      if (pendingScrollToUserMessageId.value) {
        const messageId = pendingScrollToUserMessageId.value;
        pendingScrollToUserMessageId.value = "";
        initialMessageScrollDone.value = true;
        if (!scrollLatestUserMessageToTop("instant")) {
          scrollMessageToTop(messageId, "instant");
        }
        return;
      }
      if (!initialMessageScrollDone.value) {
        initialMessageScrollDone.value = true;
        scrollMessagesToBottom("instant");
        return;
      }
      if (!shouldHoldStreamScroll.value) {
        scrollMessagesToBottom("smooth");
      }
    }

    function scheduleUserMessageTopScroll(messageId: string) {
      pendingScrollToUserMessageId.value = messageId;
      scrollAfterRender(() => {
        updateStreamSpacerHeight();
        scrollAfterRender(() => {
          if (pendingScrollToUserMessageId.value === messageId) {
            pendingScrollToUserMessageId.value = "";
          }
          initialMessageScrollDone.value = true;
          scrollLatestUserMessageToTop("instant");
          window.requestAnimationFrame(() => {
            scrollLatestUserMessageToTop("instant");
          });
        });
      });
    }

    function scheduleMessagesBottomScroll(behavior: ScrollBehavior = "smooth") {
      scrollAfterRender(() => {
        scrollMessagesToBottom(behavior);
      });
    }

    function scrollAfterRender(action: () => void) {
      void nextTick(() => {
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(action);
        });
      });
    }

    function updateStreamSpacerHeight() {
      const element = messageList.value;
      const fallbackHeight = Math.round(window.innerHeight * 0.8);
      streamSpacerHeight.value = Math.max(element?.clientHeight ?? fallbackHeight, 240);
    }

    function scrollMessagesToBottom(behavior: ScrollBehavior = "instant") {
      const element = messageList.value;
      if (!element) return;
      element.scrollTo({ top: element.scrollHeight, behavior });
    }

    function scrollLatestUserMessageToTop(behavior: ScrollBehavior = "instant") {
      const container = messageList.value;
      if (!container) return false;
      const userMessages = Array.from(container.querySelectorAll<HTMLElement>(".message.user-message"));
      const target = userMessages[userMessages.length - 1];
      if (!target) return false;
      scrollElementToTop(container, target, behavior);
      return true;
    }

    function scrollMessageToTop(messageId: string, behavior: ScrollBehavior = "smooth") {
      const container = messageList.value;
      if (!container) return;
      const target = Array.from(container.querySelectorAll<HTMLElement>(".message"))
        .find((element) => element.dataset.messageId === messageId);
      if (!target) return;
      scrollElementToTop(container, target, behavior);
    }

    function scrollElementToTop(container: HTMLElement, target: HTMLElement, behavior: ScrollBehavior) {
      const targetTop = target.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
      container.scrollTo({ top: Math.max(targetTop - 16, 0), behavior });
    }

    void nextTick(resizeDraftInput);
    void loadBootstrap();
    connectEvents();

    onBeforeUnmount(() => {
      eventSource.value?.close();
      if (refreshTimer.value !== null) {
        window.clearTimeout(refreshTimer.value);
      }
      if (compactStatusTimer.value !== null) {
        window.clearTimeout(compactStatusTimer.value);
      }
      if (compactErrorTimer.value !== null) {
        window.clearTimeout(compactErrorTimer.value);
      }
      stopPostAgentRefreshTimer();
      stopColumnResize();
    });

    return {
      activeDialog,
      agentPhase,
      abortCompaction,
      apiKeyInput,
      agentHealth,
      activeModel,
      activeProject,
      activeProjectFiles,
      activeProjectId,
      addManualModel,
      abortRetry,
      apiOptions,
      thinkingCompatOptions,
      activeTopPanel,
      agentState,
      cancelDeleteSession,
      cancelRenameProject,
      cancelRenameSession,
      commands,
      commandSuggestions,
      attachments,
      availableThinkingLevels,
      availableSendThinkingLevels,
      collapsedSessionIds,
      collapsedProviders,
      configSummary,
      compactError,
      compactStatus,
      compactStatusKind,
      customPlanTasks,
      completedUserTasks,
      customProjectError,
      customProjectMode,
      customProjectPath,
      customProjectInput,
      deletingSessionId,
      activeSession,
      activeSessionId,
      activeThinkingLevel,
      draft,
      draftInput,
      fileInput,
      editingProjectId,
      expandedToolMessageId,
      confirmDeleteSession,
      fetchedProviderModelIds,
      hasFetchedProviderModels,
      hasBuiltinCommandSuggestions,
      hasPiAgentCommands,
      highlightedCommandIndex,
      isExplorerOpen,
      hasEarlierMessages,
      isBlankSession,
      isCompacting,
      isCustomProjectOpen,
      isDarkMode,
      isCreatingDefaultProject,
      heartbeatTask,
      dreamTask,
      openUserTasks,
      openTaskItems,
      recurringUserTasks,
      visibleUserTasks,
      selectedUserTaskPanelTitle,
      selectedUserTaskPanelCount,
      isUserTaskPanel,
      planRunStats,
      isFetchingProviderModels,
      isCommandDropdownOpen,
      isProjectMenuOpen,
      isLoadingSkills,
      isLoadingPlan,
      isModelDropdownOpen,
      isRefreshingAll,
      isRefreshingFiles,
      isRightPanelVisible,
      isSidebarVisible,
      isThinkingDropdownOpen,
      isToolPresetOpen,
      isStreaming,
      shouldHoldStreamScroll,
      loadProjectDetails,
      loadEarlierMessages,
      loadPromptFiles,
      loadResources,
      loadSessionTree,
      refreshProjectFiles,
      messages,
      messageWindowSummary,
      isLoadingEarlierMessages,
      messageList,
      models,
      modelsConfig,
      modelSetupHint,
      modelDrafts,
      modelSaveStatus,
      modelTestResult,
      notice,
      planError,
      planForm,
      newTaskText,
      taskDraft,
      taskDraftTargetId,
      editingTaskId,
      taskTitleDraft,
      deletingTaskId,
      planMinutes,
      planSaveStatus,
      planTickMinutes,
      extensionResources,
      enabledExtensionCount,
      existingPromptFiles,
      branchRows,
      branchEmptyText,
      promptFiles,
      promptResources,
      previewProjectFile,
      previewResource,
      previewDataUrl,
      previewDownloadUrl,
      previewMode,
      previewResourceMeta,
      previewWrapLines,
      projectNameDraft,
      providerApiKey,
      providerApiType,
      providerAuthHeader,
      providerBaseUrl,
      providerDisableDeveloperRole,
      providerDisplayNameDraft,
      providerNameDraft,
      providerNameOriginal,
      projects,
      resources,
      renamingSessionId,
      rightPanelToggleTitle,
      sendModel,
      sendModelId,
      sendThinkingLevel,
      settingsPanel,
      settingsResourceCount,
      selectedModelDraft,
      selectedModelIndex,
      selectedPlanTaskId,
      selectedFetchedModelIds,
      selectedFetchedModelCount,
      selectBranchLeaf,
      selectedProviderDisplayName,
      selectedProviderName,
      sessionNameDraft,
      sidebarToggleTitle,
      showApiKey,
      systemPrompt,
      skillResources,
      skills,
      selectedSkill,
      selectedSkillPath,
      skillPluginMode,
      skillGroups,
      skillError,
      skillTogglePath,
      taskMutationId,
      taskDraftModeLabel,
      taskDraftScheduleLabel,
      taskDraftSourceLabel,
      taskDraftEveryMinutes,
      setTaskDraftEveryMinutes,
      taskDraftOnceLocalValue,
      setTaskDraftOnceAt,
      setTaskDraftScheduleKind,
      taskSchedulePresetOptions,
      setTaskDraftPreset,
      setTaskDraftCronExpr,
      setTaskDraftCronTz,
      taskBadgeLabels,
      taskBadgeClass,
      isExecutableTask,
      skillAddMode,
      skillInstallScope,
      skillSearchQuery,
      skillSearchResults,
      skillSearchError,
      isSearchingSkills,
      isSavingPlan,
      isDreamPromptEditorOpen,
      installingSkillPackage,
      thinkingLabel,
      thinkingLevels,
      thinkingLevelDescriptions,
      testingModelKey,
      tools,
      toolPresetOptions,
      currentToolPreset,
      currentToolPresetLabel,
      phaseLabel,
      topbarStats,
      lastVisibleMessageId,
      visibleStreamingMessage,
      visibleMessages,
      visibleSessions,
      workspaceStyle,
      applyModelInline,
      applyRenameProject,
      applyRenameSession,
      applyThinkingInline,
      applyCustomProject,
      cancelCustomProject,
      closeDialog,
      compactSession,
      createNewSession,
      fetchProviderModels,
      saveModelProvider,
      saveTasksConfig,
      resetDreamPrompt,
      createUserTask,
      createTaskDraftFromTask,
      confirmTaskDraft,
      cancelTaskDraft,
      startTaskTitleEdit,
      cancelTaskTitleEdit,
      saveTaskTitleEdit,
      startDeleteUserTask,
      cancelDeleteUserTask,
      confirmDeleteUserTask,
      selectProviderConfig,
      selectProviderSettings,
      setFetchedModelSelected,
      setPlanMinutes,
      setPlanTickMinutes,
      setUserTaskCompleted,
      setUserTaskCompletedFromEvent,
      forkFromMessage,
      forkMessages,
      handlePointerDown,
      handleDraftCompositionEnd,
      handleDraftCompositionStart,
      handleDraftInput,
      handleDraftKeydown,
      handleAttachmentPaste,
      handleThinkingLevelModeChange,
      handleThinkingLevelValueInput,
      handleAutoCompactionChange,
      handleQueueModeChange,
      openDefaultProject,
      openCustomProject,
      openCommandDialog,
      openDialog,
      toggleCommandDropdown,
      cloneSession,
      copyMessage,
      editFromMessage,
      referenceProjectFile,
      handleProjectFileClick,
      handleAttachmentChange,
      insertCommand,
      runBuiltinCommand,
      builtinCommands,
      searchSkills,
      installSkillPackage,
      toggleExtensionResource,
      saveExtensionChanges,
      resetExtensionDrafts,
      extensionGlobalEnabled,
      extensionProjectEnabled,
      hasExtensionDraftChanges,
      isSavingExtensions,
      extensionTogglePath,
      extensionError,
      extensionSaveStatus,
      resourceScopeLabel,
      extensionStatusLabel,
      applyToolPreset,
      refreshAll,
      refreshSettingsData,
      refreshHealth,
      resizeDraftInput,
      scrollMessagesToBottom,
      selectProject,
      selectSession,
      selectCommandSuggestion,
      sendSteer,
      sendFollowUp,
      setAutoRetry,
      selectModelDraft,
      openFilePicker,
      removeAttachment,
      removeManualModel,
      resetProviderDraft,
      startDeleteSession,
      startColumnResize,
      startRenameProject,
      startRenameSession,
      stopGeneration,
      submitPrompt,
      streamSpeedClass,
      streamTextVisible,
      streamThinkingVisible,
      streamSpacerHeight,
      streamingMessage,
      streamingTokenStats,
      bindStreamTextElement,
      bindStreamThinkingElement,
      toggleSkillModelInvocation,
      testSelectedModel,
      themeToggleTitle,
      toggleProjectMenu,
      toggleProviderCollapsed,
      isProjectFileExpanded,
      toggleRightPanel,
      toggleSidebar,
      toggleTheme,
      toggleTopPanel,
      toggleModelImageInput,
      toggleModelDeveloperRoleCompat,
      toggleToolMessage,
      closePreviewResource,
      togglePreviewWrapLines,
      isAssistantMessageError,
      isToolMessageError,
      canEditFromMessage,
      canForkFromMessage,
      hasSessionChildren,
      toggleSessionCollapsed,
      assistantOrderedBlocks,
      assistantMetaLabel,
      formatStreamingSpeed,
      systemMetaLabel,
      isCompactMarker,
      compactMarkerText,
      assistantErrorTitle,
      formatUsage,
      shouldShowAssistantFooter,
      shouldShowAssistantTime,
      shouldShowAssistantUsage,
      isToolCallBlockExpanded,
      isToolCallError,
      toggleToolCallBlock,
      toolCallPreview,
      toolCallResultText,
      toolCallStatus,
      toolCallTitle,
      toolMessagePreview,
      toolMessageStatus,
      toolMessageTitle,
      taskScheduleLabel,
      taskStatusLabel,
      planRunsForTask,
      runDeliveryLabel,
      runDurationLabel,
      runMessagePreview,
      runStatusClass,
      runStatusLabel,
      runTimeLabel,
      runTriggerLabel,
      tasksConfig,
      isPreviewHtml,
      isPreviewMarkdown,
      renderMarkdownPreview,
      setThinkingLevelMode,
      setThinkingLevelValue,
      shortPath,
      skillSourceLabel,
      thinkingLevelMode,
      thinkingLevelValue,
      exportHtml,
      newProjectName
    };
  }
});

type TextMessageBlock = Extract<ChatMessageBlock, { type: "text" }>;
type ToolCallMessageBlock = Extract<ChatMessageBlock, { type: "toolCall" }>;

function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function readDownloadFileName(disposition: string | null): string {
  if (!disposition) return `pi-session-${Date.now()}.html`;

  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }

  const asciiMatch = /filename="([^"]+)"/i.exec(disposition);
  return asciiMatch?.[1] || `pi-session-${Date.now()}.html`;
}

function renderMarkdownPreview(content: string | undefined): string {
  return markdown.render(content ?? "");
}

function buildActivePath(nodes: SessionTreeNode[], targetId: string | null): Set<string> {
  if (!targetId) return new Set();

  function search(items: SessionTreeNode[], path: string[]): string[] | null {
    for (const node of items) {
      const nextPath = [...path, node.entry.id];
      if (node.entry.id === targetId) return nextPath;
      const found = search(node.children, nextPath);
      if (found) return found;
    }
    return null;
  }

  return new Set(search(nodes, []) ?? []);
}

function compressSessionTreeNode(node: SessionTreeNode): { node: SessionTreeNode; skipped: number } {
  let current = node;
  let skipped = 0;
  while (current.children.length === 1) {
    current = current.children[0];
    skipped += 1;
  }
  return { node: current, skipped };
}

function sessionTreeHasBranch(nodes: SessionTreeNode[]): boolean {
  for (const node of nodes) {
    if (node.children.length > 1) return true;
    if (sessionTreeHasBranch(node.children)) return true;
  }
  return false;
}

function flattenBranchRows(nodes: SessionTreeNode[], activePathIds: Set<string>): BranchTreeRow[] {
  return nodes.flatMap((node, index) =>
    flattenBranchNode(node, activePathIds, index === nodes.length - 1, [])
  );
}

function flattenBranchNode(
  node: SessionTreeNode,
  activePathIds: Set<string>,
  isLast: boolean,
  parentLines: boolean[]
): BranchTreeRow[] {
  const compressed = compressSessionTreeNode(node);
  const representative = compressed.node;
  const row: BranchTreeRow = {
    id: representative.entry.id,
    label: sessionTreeEntryLabel(representative.entry),
    role: sessionTreeEntryRole(representative.entry),
    skipped: compressed.skipped,
    isLast,
    parentLines,
    isActive: activePathIds.has(representative.entry.id),
    isOnPath: activePathIds.has(node.entry.id) || activePathIds.has(representative.entry.id)
  };
  return [
    row,
    ...representative.children.flatMap((child, index) =>
      flattenBranchNode(child, activePathIds, index === representative.children.length - 1, [...parentLines, !isLast])
    )
  ];
}

function sessionTreeEntryRole(entry: SessionTreeEntry): string | null {
  const role = entry.message?.role;
  return role === "user" || role === "assistant" ? role : null;
}

function sessionTreeEntryLabel(entry: SessionTreeEntry): string {
  if (entry.label) return trimBranchLabel(entry.label);
  if (entry.summary) return trimBranchLabel(entry.summary);
  if (entry.type === "message" && entry.message) {
    const text = sessionTreeMessageContentText(entry.message.content);
    if (text) return trimBranchLabel(text);
    if (entry.message.role === "assistant") return "[assistant]";
    if (entry.message.role === "user") return "[user]";
  }
  return entry.customType || entry.type;
}

function sessionTreeMessageContentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((item) => {
      if (typeof item === "string") return item;
      if (!isRecord(item)) return "";
      if (typeof item.text === "string") return item.text;
      if (typeof item.content === "string") return item.content;
      return "";
    })
    .filter(Boolean)
    .join(" ");
}

function trimBranchLabel(text: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized.length > 40 ? `${normalized.slice(0, 40)}...` : normalized;
}

function normalizeEventMessage(value: unknown, fallbackId: string): ChatMessage | null {
  if (!isRecord(value)) return null;
  const role = normalizeMessageRole(value.role);
  if (!role) return null;

  const blocks = contentToMessageBlocks(value.content);
  const usage = readMessageUsage(value.usage);
  return {
    id: readMessageId(value, fallbackId),
    role,
    text: blocksToMessageText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined,
    time: typeof value.timestamp === "number" ? formatEventTime(value.timestamp) : undefined,
    provider: readOptionalString(value.provider),
    model: readOptionalString(value.model),
    api: readOptionalString(value.api),
    stopReason: readOptionalString(value.stopReason),
    errorMessage: readOptionalString(value.errorMessage),
    toolName: readOptionalString(value.toolName),
    toolCallId: readOptionalString(value.toolCallId),
    isError: typeof value.isError === "boolean" ? value.isError : undefined,
    usage
  };
}

function normalizeStreamEventMessage(
  rawMessage: unknown,
  rawAssistantEvent: unknown,
  previous: ChatMessage | null,
  fallbackId: string
): ChatMessage | null {
  const normalized = normalizeEventMessage(rawMessage, fallbackId);
  if (!normalized || normalized.role !== "assistant") return normalized;
  if (!isRecord(rawAssistantEvent) || typeof rawAssistantEvent.type !== "string") return normalized;

  const event = rawAssistantEvent;
  const eventType = event.type;
  if (
    eventType !== "text_start" &&
    eventType !== "text_delta" &&
    eventType !== "text_end" &&
    eventType !== "thinking_start" &&
    eventType !== "thinking_delta" &&
    eventType !== "thinking_end" &&
    eventType !== "toolcall_start" &&
    eventType !== "toolcall_delta" &&
    eventType !== "toolcall_end"
  ) {
    return normalized;
  }

  const blocks = previous?.role === "assistant"
    ? cloneMessageBlocks(previous.blocks ?? [])
    : [];
  const base = {
    ...normalized,
    id: previous?.id ?? normalized.id
  };

  if (eventType.startsWith("text_")) {
    const index = readContentIndex(event, blocks.length);
    const text =
      eventType === "text_end"
        ? readBlockText(event, "content")
        : eventType === "text_delta"
          ? readOptionalString(event.delta) ?? ""
          : "";
    const nextBlocks =
      eventType === "text_delta"
        ? appendTextBlockAt(blocks, index, text)
        : setTextBlockAt(blocks, index, text);
    return messageWithBlocks(base, nextBlocks);
  }

  if (eventType.startsWith("thinking_")) {
    const index = readContentIndex(event, blocks.length);
    const text =
      eventType === "thinking_end"
        ? readBlockText(event, "content")
        : eventType === "thinking_delta"
          ? readOptionalString(event.delta) ?? ""
          : "";
    const nextBlocks =
      eventType === "thinking_delta"
        ? appendThinkingBlockAt(blocks, index, text)
        : setThinkingBlockAt(blocks, index, text);
    return messageWithBlocks(base, nextBlocks);
  }

  const index = readContentIndex(event, blocks.length);
  const toolBlock = eventType === "toolcall_end" && isRecord(event.toolCall)
    ? toolCallEventToBlock(event.toolCall)
    : readToolCallFromPartial(event, index);
  return messageWithBlocks(base, setToolCallBlockAt(blocks, index, toolBlock));
}

function normalizeMessageRole(value: unknown): ChatMessage["role"] | null {
  if (value === "user" || value === "assistant" || value === "system") return value;
  if (value === "toolResult" || value === "tool") return "tool";
  return null;
}

function contentToMessageBlocks(content: unknown): ChatMessageBlock[] {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];

  const blocks: ChatMessageBlock[] = [];
  for (const item of content) {
    if (typeof item === "string") {
      if (item) blocks.push({ type: "text", text: item });
      continue;
    }
    if (!isRecord(item)) continue;
    if (item.type === "toolCall") {
      blocks.push({
        type: "toolCall",
        toolCallId: readToolCallId(item),
        toolName: readToolName(item),
        input: readToolInput(item)
      });
      continue;
    }
    if (item.type === "thinking") {
      const text = readBlockText(item, "thinking");
      if (text) blocks.push({ type: "thinking", text });
      continue;
    }
    const text = readBlockText(item, "text");
    if (text) blocks.push({ type: "text", text });
  }
  return blocks;
}

function cloneMessageBlocks(blocks: ChatMessageBlock[]): ChatMessageBlock[] {
  return blocks.map((block) => {
    if (block.type === "toolCall") {
      return { ...block, input: { ...block.input } };
    }
    return { ...block };
  });
}

function messageWithBlocks(message: ChatMessage, blocks: ChatMessageBlock[]): ChatMessage {
  return {
    ...message,
    text: blocksToMessageText(blocks),
    blocks: blocks.length > 0 ? blocks : undefined
  };
}

function readContentIndex(record: Record<string, unknown>, fallback: number): number {
  return typeof record.contentIndex === "number" && Number.isInteger(record.contentIndex) && record.contentIndex >= 0
    ? record.contentIndex
    : fallback;
}

function setTextBlockAt(blocks: ChatMessageBlock[], index: number, text: string): ChatMessageBlock[] {
  const next = ensureBlockIndex(blocks, index);
  next[index] = { type: "text", text };
  return trimEmptyTrailingBlocks(next);
}

function appendTextBlockAt(blocks: ChatMessageBlock[], index: number, text: string): ChatMessageBlock[] {
  const next = ensureBlockIndex(blocks, index);
  const current = next[index];
  const currentText = current?.type === "text" ? current.text : "";
  next[index] = { type: "text", text: `${currentText}${text}` };
  return trimEmptyTrailingBlocks(next);
}

function setThinkingBlockAt(blocks: ChatMessageBlock[], index: number, text: string): ChatMessageBlock[] {
  const next = ensureBlockIndex(blocks, index);
  next[index] = { type: "thinking", text };
  return trimEmptyTrailingBlocks(next);
}

function appendThinkingBlockAt(blocks: ChatMessageBlock[], index: number, text: string): ChatMessageBlock[] {
  const next = ensureBlockIndex(blocks, index);
  const current = next[index];
  const currentText = current?.type === "thinking" ? current.text : "";
  next[index] = { type: "thinking", text: `${currentText}${text}` };
  return trimEmptyTrailingBlocks(next);
}

function setToolCallBlockAt(blocks: ChatMessageBlock[], index: number, block: ToolCallMessageBlock): ChatMessageBlock[] {
  const next = ensureBlockIndex(blocks, index);
  next[index] = block;
  return trimEmptyTrailingBlocks(next);
}

function ensureBlockIndex(blocks: ChatMessageBlock[], index: number): ChatMessageBlock[] {
  const next = [...blocks];
  while (next.length <= index) {
    next.push({ type: "text", text: "" });
  }
  return next;
}

function trimEmptyTrailingBlocks(blocks: ChatMessageBlock[]): ChatMessageBlock[] {
  const next = [...blocks];
  while (next.length > 0) {
    const last = next[next.length - 1];
    if (last.type === "text" && !last.text) {
      next.pop();
      continue;
    }
    if (last.type === "thinking" && !last.text) {
      next.pop();
      continue;
    }
    break;
  }
  return next;
}

function readToolCallFromPartial(record: Record<string, unknown>, index: number): ToolCallMessageBlock {
  const block = readPartialContentBlock(record, index);
  return block ? toolCallEventToBlock(block) : { type: "toolCall", toolCallId: "", toolName: "", input: {} };
}

function readPartialContentBlock(record: Record<string, unknown>, index: number): Record<string, unknown> | null {
  if (!isRecord(record.partial) || !Array.isArray(record.partial.content)) return null;
  const block = record.partial.content[index];
  return isRecord(block) ? block : null;
}

function toolCallEventToBlock(record: Record<string, unknown>): ToolCallMessageBlock {
  return {
    type: "toolCall",
    toolCallId: readToolCallId(record),
    toolName: readToolName(record),
    input: readToolInput(record)
  };
}

function blocksToMessageText(blocks: ChatMessageBlock[]): string {
  return blocks
    .filter(isTextMessageBlock)
    .map((block) => block.text)
    .filter(Boolean)
    .join("\n");
}

function readBlockText(record: Record<string, unknown>, primaryKey: string): string {
  const primary = record[primaryKey];
  if (typeof primary === "string") return primary;
  if (typeof record.text === "string") return record.text;
  if (typeof record.content === "string") return record.content;
  return "";
}

function readToolCallId(record: Record<string, unknown>): string {
  if (typeof record.toolCallId === "string") return record.toolCallId;
  if (typeof record.id === "string") return record.id;
  return "";
}

function readToolName(record: Record<string, unknown>): string {
  if (typeof record.toolName === "string") return record.toolName;
  if (typeof record.name === "string") return record.name;
  return "";
}

function readToolInput(record: Record<string, unknown>): Record<string, unknown> {
  if (isRecord(record.input)) return record.input;
  if (isRecord(record.arguments)) return record.arguments;
  return {};
}

function readMessageUsage(value: unknown): ChatMessageUsage | undefined {
  if (!isRecord(value)) return undefined;
  const input = readNumber(value.input);
  const output = readNumber(value.output);
  const cacheRead = readNumber(value.cacheRead);
  const cacheWrite = readNumber(value.cacheWrite);
  const costTotal = isRecord(value.cost) ? readNumber(value.cost.total) : 0;
  if (input + output + cacheRead + cacheWrite + costTotal <= 0) return undefined;
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    ...(costTotal > 0 ? { cost: { total: costTotal } } : {})
  };
}

function readMessageId(record: Record<string, unknown>, fallbackId: string): string {
  if (typeof record.id === "string") return record.id;
  if (typeof record.entryId === "string") return record.entryId;
  return fallbackId;
}

function formatEventTime(timestamp: number): string {
  return formatDisplayTime(new Date(timestamp));
}

function formatDisplayTime(date: Date): string {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isToday) {
    return new Intl.DateTimeFormat("zh-CN", {
      hour: "2-digit",
      minute: "2-digit"
    }).format(date);
  }
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function visibleProjectFiles(files: ProjectFile[], expandedPaths: Record<string, boolean>): ProjectFile[] {
  const result: ProjectFile[] = [];
  const collapsedDepths: number[] = [];

  for (const file of files) {
    while (collapsedDepths.length > 0 && collapsedDepths[collapsedDepths.length - 1] >= file.depth) {
      collapsedDepths.pop();
    }
    if (collapsedDepths.length > 0) continue;

    result.push(file);
    const isExpanded = expandedPaths[file.path] ?? file.depth < 1;
    if (file.type === "folder" && !isExpanded) {
      collapsedDepths.push(file.depth);
    }
  }

  return result;
}

function readNumber(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function isThinkingLevelId(value: unknown): value is ThinkingLevelId {
  return typeof value === "string" && thinkingLevels.some((level) => level.id === value);
}

function isTextMessageBlock(block: ChatMessageBlock): block is TextMessageBlock {
  return block.type === "text";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => {
      const result = reader.result;
      if (typeof result !== "string") {
        reject(new Error("文件读取失败"));
        return;
      }
      resolve(result.split(",", 2)[1] ?? "");
    });
    reader.addEventListener("error", () => reject(reader.error ?? new Error("文件读取失败")));
    reader.readAsDataURL(file);
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDurationLabel(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

function formatPlanTime(value: string): string {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return value;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(ms));
}

function clampIntegerInput(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function clampDurationMs(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function readStoredNumber(key: string, fallback: number): number {
  const value = window.localStorage.getItem(key);
  if (value === null) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}
