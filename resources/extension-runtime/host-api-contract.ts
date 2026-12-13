/** Framework-neutral public Host contract. Core implementations and SDK consume this file. */
export const PINORY_HOST_API_VERSION = '1.0.0';
import type { AgentRequestOptions } from "./agent-contract.ts";
import type { AgentStartOptions } from "./agent-contract.ts";

import type { AgentWork } from "./agent-contract.ts";


import type { RuntimeIdentity } from "./host-contract.ts";
import type { SessionHistoryQuery } from "./host-contract.ts";
import type { SessionHistoryPage } from "./host-contract.ts";
import type { SessionHistoryRead } from "./host-contract.ts";
import type { SessionHistoryChunk } from "./host-contract.ts";
import type { FileUploadRequest } from "./workspace-contract.ts";
import type { FileUploadResult } from "./workspace-contract.ts";
import type { WorkspaceFileRequest } from "./workspace-contract.ts";
import type { ExtensionFilePathRequest } from "./workspace-contract.ts";
import type { ExtensionFilePathResult } from "./workspace-contract.ts";
import type { CollaborationSelection } from "./collaboration-contract.ts";
import type { CollaborationTask } from "./collaboration-contract.ts";
import type { PlatformCapabilities } from "./platform-contract.ts";
import type { ActivityInput } from "./platform-contract.ts";
import type { ActivityItem } from "./platform-contract.ts";
import type { ExtensionDataDirectories } from "./extension-data.ts";
import type { BackgroundPlanInput } from "./background-contract.ts";
import type { BackgroundScheduleResult } from "./background-contract.ts";
import type { BackgroundAccountInput } from "./background-contract.ts";
import type { BackgroundAccountBinding } from "./background-contract.ts";
import type { BotTaskPort } from "./bot-task-contract.ts";
import type { ExtensionDataScope } from "./extension-scopes.ts";
import type { ExtensionInstallationScope } from "./extension-scopes.ts";
import type { RuntimeEnvironmentDeclaration } from "./runtime-manager.d.mts";
import type { Progress } from "@modelcontextprotocol/sdk/types.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";






export type PinoryHostApi = {
    services: {
        authorization: (input: import('./service-contract.ts').ProductAuthorization) => Promise<unknown>;
        packages: (input: import('./service-contract.ts').PackageOperation) => Promise<unknown>;
        list: <T extends import('./service-contract.ts').ServiceListOptions = {}>(options?: T) => Promise<import('./service-contract.ts').ServiceListResult<T>>;
        request: (input: import('./service-contract.ts').ServiceRequest) => Promise<unknown>;
    };
    runtime: {
        context: () => Promise<RuntimeIdentity>;
    };
    sessions: {
        list: (query: SessionHistoryQuery) => Promise<SessionHistoryPage>;
        read: (query: SessionHistoryRead) => Promise<SessionHistoryChunk>;
    };
    files: {
        sources: (input: import('./file-source-management.ts').FileSourceManagementRequest) => Promise<import('./file-source-management.ts').FileSourceManagementResult>;
        upload: (input: FileUploadRequest) => Promise<FileUploadResult>;
        request: (input: WorkspaceFileRequest) => Promise<unknown>;
        /** Translate stable references and process paths through the active execution plan. */
        path: (input: ExtensionFilePathRequest) => Promise<ExtensionFilePathResult>;
    };
    collaboration: {
        start: (input: {
            messageId: string;
            instruction: string;
            agents: CollaborationSelection["agents"];
        }) => Promise<CollaborationTask>;
        read: (taskId: string) => Promise<CollaborationTask>;
        dispatch: (taskId: string, assignments: Array<{
            key: string;
            agentId: string;
            instruction: string;
            dependsOn?: string[];
            continueBranchId?: string;
            resources?: string[];
        }>) => Promise<import('./collaboration-contract.ts').CollaborationDispatch>;
        wait: (taskId: string, branchIds?: string[]) => Promise<import('./collaboration-contract.ts').CollaborationResult>;
        cancel: (taskId: string, branchId?: string) => Promise<CollaborationTask>;
    };
    /** Bound to the current Bot caller and conversation, if this is a Bot task. */
    botTasks?: BotTaskPort;
    capabilities: () => Promise<PlatformCapabilities>;
    activity: {
        update: (item: ActivityInput, options?: {
            onCancel?: () => void | Promise<void>;
        }) => Promise<ActivityItem>;
        list: () => Promise<ActivityItem[]>;
        markRead: (key: string) => Promise<ActivityItem>;
        cancel: (key: string) => Promise<void>;
    };
    agent: {
        list: () => Promise<ProjectAgent[]>;
        capture: (options?: AgentRequestOptions & {
            sessionId?: string;
            createSession?: boolean;
        }) => Promise<ExtensionAgentOrigin>;
        release: (originId: string) => Promise<void>;
        start: (options: AgentStartOptions & {
            onUpdate?: (work: ExtensionWork) => void;
        }) => Promise<ExtensionWork>;
        read: (requestId: string) => Promise<ExtensionWork>;
        cancel: (requestId: string) => Promise<ExtensionWork>;
    };
    ai: {
        capture: (options: {
            sessionId: string;
            enabled: boolean;
        }) => Promise<void>;
        generate: (options: ExtensionInferenceOptions) => Promise<{
            text: string;
            model: {
                provider: string;
                id: string;
            };
            usage: unknown;
        }>;
        fork: (options: SnapshotInferenceOptions) => Promise<{
            text: string;
            model: {
                provider: string;
                id: string;
            };
            usage: unknown;
            estimatedInputTokens: number;
            sessionId: string;
        }>;
    };
    version: 1;
    extensionId: string;
    extensionKind: ExtensionKind;
    cwd: string;
    agentDir: string;
    readonly data: ExtensionDataDirectories;
    locks: {
        acquire: (key: string, options?: {
            signal?: AbortSignal;
            wait?: boolean;
        }) => Promise<string>;
        release: (lease: string) => Promise<void>;
    };
    paths: {
        agentDir: string;
        globalModelsFile: string;
    };
    background: {
        schedule: (plan: BackgroundPlanInput) => Promise<BackgroundScheduleResult>;
        cancel: (plan: {
            serviceId: string;
            planId: string;
        }) => Promise<void>;
        bindAccount: (account: BackgroundAccountInput) => Promise<BackgroundAccountBinding>;
        unbindAccount: (account: BackgroundAccountInput) => Promise<void>;
        startService: (options: BackgroundServiceStartOptions) => Promise<BackgroundServiceStartResult>;
        getServiceHandle: <T extends BackgroundServiceHandle = BackgroundServiceHandle>(options: {
            cwd: string;
            pluginId: string;
            serviceId: string;
        }) => T | undefined;
        stopServices: (options?: BackgroundServicesStopOptions) => Promise<void>;
        stopService: (options: BackgroundServiceStopOptions) => Promise<void>;
    };
    security: {
        enforceExecution: (request: Omit<ExecutionRequest, "projectDir"> & {
            projectDir?: string;
        }) => Promise<void>;
        runCommand: (request: SecurityCommandRequest & {
            projectDir?: string;
        }) => Promise<SecurityCommandResult>;
        startCommand: (request: SecurityCommandRequest & {
            projectDir?: string;
        }) => Promise<SecurityCommandHandle>;
        connectMcp: (config: UiMcpServerConfig, options?: {
            projectDir?: string;
            sessionId?: string;
            taskId?: string;
            constraints?: ExecutionConstraints;
        }) => Promise<HostMcpConnection>;
    };
    browser: {
        call: (name: string, args?: Record<string, unknown>, options?: {
            signal?: AbortSignal;
            sessionId?: string;
            taskId?: string;
            onprogress?: (value: import("@modelcontextprotocol/sdk/types.js").Progress) => void;
        }) => Promise<import("@modelcontextprotocol/sdk/types.js").CallToolResult>;
        panel: (action: string, viewerId?: string, payload?: Record<string, unknown>, options?: {
            signal?: AbortSignal;
        }) => Promise<any>;
        openDisplay: (ticket: string) => Promise<{
            id: string;
        }>;
        readDisplay: (id: string) => Promise<{
            data?: string;
            done?: boolean;
        }>;
        writeDisplay: (id: string, data: string) => Promise<void>;
        closeDisplay: (id: string) => Promise<void>;
    };
    interaction: {
        request: (options: UserInputSpec & {
            sessionId?: string;
            signal?: AbortSignal;
        }) => Promise<Record<string, string>>;
    };
    secrets: {
        unlock: (options: {
            provider: string;
            scope: string;
            sessionId?: string;
            signal?: AbortSignal;
            timeoutMs?: number | null;
        }) => Promise<void>;
    };
    channel: {
        dataDir: (cwd: string, pluginId: string, channelId: string) => string;
        readNotificationTarget: (dir: string) => ChannelNotificationTarget | null;
        writeNotificationTarget: (dir: string, target: ChannelNotificationTarget) => void;
        claimMessage: (dir: string, key: string) => boolean;
        messageKey: (params: {
            id?: string | number;
            seq?: string | number;
            fallback: unknown;
        }) => string;
        appendRun: (dir: string, run: ChannelRunRecord) => void;
        registerNotifyHandler: (options: {
            cwd: string;
            pluginId: string;
            handler: ChannelNotifyHandler;
        }) => () => void;
        unregisterNotifyHandler: (options: {
            cwd: string;
            pluginId: string;
        }) => void;
        sendNotification: (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;
        runTextReply: (options: ChannelTextReplyOptions) => Promise<string>;
        runReply: (options: ChannelTextReplyOptions) => Promise<ChannelReply>;
        runCompact: (options: ChannelControlOptions) => Promise<string>;
        resetSession: (options: ChannelControlOptions) => Promise<boolean>;
        shutdownReplyWorkers: (cwd?: string, workerEnv?: string) => void;
        getTurnContext: () => ChannelTurnContext | undefined;
        parseSlashCommand: (text: string) => ChannelSlashCommand | null;
    };
    extensions: {
        notifyDataChanged: (options?: {
            sharedFiles?: boolean;
        }) => Promise<void>;
        discoverResources: (options: {
            cwd: string;
            agentDir: string;
            kind?: ExtensionKind;
            includeDisabled?: boolean;
        }) => ExtensionResource[];
        readManifest: (extensionPath: string, kind?: ExtensionKind) => UiExtensionManifest;
        readConfigState: (projectDir: string, extensionId: string, manifest?: UiExtensionManifest, kind?: ExtensionKind) => UiExtensionConfigState;
    };
    path: {
        key: (pathValue: string) => string;
        isSameOrInsideDirectory: (parentDir: string, targetPath: string) => boolean;
    };
};

export type ProjectAgent = AgentPreferences & {
    id: string;
    projectId: string;
    isDefault: boolean;
    instructions: string;
};

export type AgentPreferences = {
    name: string;
    description: string;
    model: AgentModelPreference;
    extensions: AgentExtensionPreference;
};

export type AgentModelPreference = {
    mode: "inherit";
} | {
    mode: "select";
    provider: string;
    modelId: string;
    thinking?: string;
};

export type AgentExtensionPreference = {
    mode: "inherit";
} | {
    mode: "select";
    extensionIds: string[];
};

export type ExtensionAgentOrigin = {
    id: string;
    agentId: string;
    sessionId: string;
};

export type ExtensionWork = ExtensionWorkOwner & AgentWork;

export type ExtensionWorkOwner = {
    projectDir: string;
    extensionId: string;
    extensionKind: "app" | "plugin";
    instanceId?: string;
    installation?: string;
};

export type ExtensionInferenceOptions = {
    agentId?: string;
    prompt: string;
    systemPrompt?: string;
    provider?: string;
    modelId?: string;
    maxTokens?: number;
    yieldToSession?: string;
    signal?: AbortSignal;
    onText?: (text: string) => void;
};

export type SnapshotInferenceOptions = {
    agentId?: string;
    prompt: string;
    sessionId?: string;
    maxInputTokens?: number;
    maxTokens?: number;
    signal?: AbortSignal;
};

export type ExtensionKind = "app" | "plugin";

export type BackgroundServiceStartOptions = {
    cwd: string;
    pluginId: string;
    extensionKind?: "app" | "plugin";
    serviceId: string;
    signature: string;
    idleTimeoutMs?: number;
    start: () => BackgroundServiceHandle | Promise<BackgroundServiceHandle>;
};

export type BackgroundServiceHandle = {
    status?: string;
    stop: (reason: BackgroundServiceStopReason) => void | Promise<void>;
};

export type BackgroundServiceStopReason = "shutdown" | "reload" | "idle" | "error";

export type BackgroundServiceStartResult = {
    started: boolean;
    status: string;
};

export type BackgroundServicesStopOptions = {
    cwd?: string;
    pluginId?: string;
    extensionKind?: "app" | "plugin";
    reason?: BackgroundServiceStopReason;
};

export type BackgroundServiceStopOptions = {
    cwd: string;
    pluginId: string;
    extensionKind?: "app" | "plugin";
    serviceId: string;
    reason?: BackgroundServiceStopReason;
};

export type ExecutionRequest = {
    projectDir: string;
    capability: ExecutionCapability;
    source: ExecutionSource;
    operation?: string;
    resource?: string;
    resourceKind?: ResourceSelector["kind"];
    command?: string;
    networkHost?: string;
    background?: boolean;
    /** Set only by the supervisor after checking that this extension service is enabled.
     * This exempts its lifecycle start, never its subsequent background operations. */
    enabledPluginServiceStart?: boolean;
    usesSecret?: boolean;
    sessionId?: string;
    taskId?: string;
    parentRequestId?: string;
    /** Human-readable context shown when a host capability needs confirmation. */
    summary?: string;
    chain?: PrincipalRef[];
    signal?: AbortSignal;
    /** Human response deadline, independent of operation execution time. null waits until cancelled. */
    waitTimeoutMs?: number | null;
    constraints?: ExecutionConstraints;
    /** Stable package/App/Skill identity used to derive its private data root. */
    extensionId?: string;
    extensionKind?: "app" | "plugin" | "skill";
    extensionDataScopes?: ExtensionDataScope[];
    extensionInstallationScope?: ExtensionInstallationScope;
    /** Host-resolved owner of global extension data. */
    extensionAgentDir?: string;
    /** Host-resolved private data root. */
    directoryRoot?: string;
};

export type { ExecutionCapability } from "./execution-capabilities.ts";
import type { ExecutionCapability } from "./execution-capabilities.ts";


export type ExecutionSource = "pi" | "rpc" | "mcp" | "plugin" | "app" | "codemode" | "task" | "system";

export type ResourceSelector = {
    kind: "path";
    path: string;
    access?: "read" | "write" | "delete";
} | {
    kind: "execution-path";
    path: string;
    access: "read" | "write";
} | {
    kind: "command";
    executable: string;
    arguments?: string[];
    cwd?: string;
    shell?: string;
} | {
    kind: "network";
    protocol?: string;
    host: string;
    port?: number;
    direction?: "outbound" | "inbound";
} | {
    kind: "secret";
    provider: string;
    reference?: string;
    field?: string;
} | {
    kind: "mcp";
    server: string;
    tool?: string;
    configuration?: string;
    argumentsHash?: string;
} | {
    kind: "plugin";
    plugin: string;
    version?: string;
    fingerprint?: string;
} | {
    kind: "app";
    app: string;
    version?: string;
    fingerprint?: string;
} | {
    kind: "task";
    task: string;
} | {
    kind: "browser";
    instance?: string;
    origin?: string;
} | {
    kind: "generic";
    value: string;
};

export type PrincipalRef = {
    kind: PrincipalKind;
    id: string;
    label?: string;
    version?: string;
    fingerprint?: string;
};

export type PrincipalKind = "user" | "project" | "session" | "runtime" | "plugin" | "app" | "skill" | "mcp-server" | "codemode" | "task-run" | "channel-worker" | "child-process";

export type ExecutionConstraints = {
    cwd?: string;
    roots?: string[];
    /** Host-issued access to global Pinory files. */
    globalAccess?: "deny" | "read" | "write";
    /** Host-issued full filesystem access for the project Agent in unrestricted local mode. */
    unrestrictedLocalAgent?: boolean;
    /** Host-derived access to .pi; nested callers may only narrow it. */
    projectConfig?: boolean;
    /** Host-issued task ceiling. It cannot be widened by nested tools. */
    readOnly?: boolean;
    /** Host-assigned private storage; independent of business roots. Never accept from worker RPC. */
    extensionStorage?: {
        id: string;
        kind: "app" | "plugin" | "skill";
        data: ExtensionDataDirectories;
        /** Host-verified installed code; valid as a read-only execution cwd only. */
        packagePath?: string;
    };
    network?: "allow" | "deny" | "proxy";
    timeoutMs?: number;
    maxOutputBytes?: number;
    maxMemoryBytes?: number;
    maxProcesses?: number;
    containerImage?: string;
    containerUser?: string;
    allowedEnvironment?: string[];
    runner?: RunnerBackend;
};

/** Open identifier: trusted host adapters do not require editing a backend union. */
export type RunnerBackend = string;

export type SecurityCommandRequest = {
    executable: string;
    environment?: UiMcpServerConfig["environment"];
    arguments?: string[];
    cwd?: string;
    env?: Record<string, string>;
    stdin?: string;
    timeoutMs?: number;
    maxOutputBytes?: number;
    capability?: ExecutionRequest["capability"];
    source?: ExecutionRequest["source"];
    operation?: string;
    resource?: string;
    resourceKind?: ExecutionRequest["resourceKind"];
    background?: boolean;
    sessionId?: string;
    taskId?: string;
    signal?: AbortSignal;
    constraints?: ExecutionConstraints;
};

export type UiMcpServerConfig = {
    transport: UiMcpServerTransport;
    /** Package-owned standard HTTP MCP handler (alternative to a network URL). */
    entry?: string;
    handler?: string;
    /** Requires a project service unavailable inside a detached workspace. */
    requiresProjectHost?: boolean;
    adapter?: ExtensionMcpAdapter;
    protocolVersion?: "2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25" | "2026-07-28";
    command?: string;
    environment?: RuntimeEnvironmentDeclaration;
    args?: string[];
    env?: Record<string, string>;
    cwd?: string;
    url?: string;
    headers?: Record<string, string>;
    connectionTimeoutMs?: number;
    requestTimeoutMs?: number;
    toolTimeouts?: Record<string, number>;
    idleTimeoutMs?: number;
    restartMaxAttempts?: number;
    restartBackoffMs?: number;
    tools?: UiMcpToolConfig[];
    toolLoading?: "eager" | "deferred";
};

export type UiMcpServerTransport = "stdio" | "sse" | "streamable-http";

export type ExtensionMcpAdapter = {
    api: string;
    tools: Array<UiMcpToolConfig & {
        path: string;
    }>;
};

export type UiMcpToolConfig = {
    name: string;
    title?: string;
    description?: string;
    inputSchema: JsonValue;
    _meta?: Record<string, unknown>;
    outputSchema?: Record<string, unknown>;
    annotations?: Record<string, unknown>;
};

export type JsonValue = null | boolean | number | string | JsonValue[] | {
    [key: string]: JsonValue;
};

export type SecurityCommandResult = {
    code: number | null;
    signal: NodeJS.Signals | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    truncated: boolean;
    backend: string;
    durationMs: number;
};

export type SecurityCommandHandle = {
    pid: number | undefined;
    stdin: NodeJS.WritableStream;
    stdout: NodeJS.ReadableStream;
    stderr: NodeJS.ReadableStream;
    terminate: () => Promise<void>;
    cleanup: () => Promise<void>;
};

export type HostMcpConnection = {
    backend: "pi" | "sdk2" | "legacy-sse";
    readonly pid: number | undefined;
    /** Authorized environment readiness, separate from protocol connection time. */
    prepare?: () => Promise<void>;
    connect: () => Promise<void>;
    ping?: (options?: McpCallOptions) => Promise<unknown>;
    listTools: (options?: McpCallOptions) => Promise<Tool[]>;
    callTool: (params: {
        name: string;
        arguments?: Record<string, unknown>;
        _meta?: Record<string, unknown>;
    }, options?: McpCallOptions) => Promise<CallToolResult>;
    close: () => Promise<void>;
    readResource?: (params: {
        uri: string;
    }, options?: McpCallOptions) => Promise<import("@modelcontextprotocol/client").ReadResourceResult>;
    listResources?: (options?: McpCallOptions) => Promise<import("@modelcontextprotocol/client").ListResourcesResult>;
    listen?: (uris: string[]) => Promise<() => Promise<void>>;
    onNotification?: (listener: (notification: {
        method: string;
        params?: Record<string, unknown>;
    }) => void) => () => void;
    /** Called when the transport closes. An error is supplied for unexpected closure. */
    onclose?: (error?: Error) => void;
    onerror?: (error: Error) => void;
    onstderr?: (chunk: string) => void;
};

export type McpCallOptions = {
    timeout?: number;
    maxTotalTimeout?: number;
    signal?: AbortSignal;
    onprogress?: (progress: Progress) => void;
};

export type UserInputSpec = {
    title: string;
    message?: string;
    fields: UserInputField[];
    timeoutMs?: number | null;
};

export type UserInputField = {
    id: string;
    label: string;
    type?: "text" | "password";
    required?: boolean;
    maxLength?: number;
};

export type ChannelNotificationTarget = {
    pluginId?: string;
    extensionKind?: "app" | "plugin";
    channelId: string;
    targetId: string;
    participantId: string;
    updatedAt: string;
    groupId?: string;
    contextToken?: string;
    lastMessageId?: string;
    targetLabel?: string;
};

export type ChannelRunRecord = Record<string, unknown>;

export type ChannelNotifyHandler = (request: ChannelNotifyRequest) => Promise<ChannelNotifyResult>;

export type ChannelNotifyRequest = {
    cwd: string;
    text: string;
    attachments?: ChannelAttachment[];
    channelId?: string;
    target?: ChannelNotificationTarget;
    taskId?: string;
    runId?: string;
};

export type ChannelAttachment = {
    path: string;
    name?: string;
    mimeType?: string;
};

export type ChannelNotifyResult = {
    delivered: boolean;
    message: string;
    deliveries: ChannelNotifyDelivery[];
};

export type ChannelNotifyDelivery = {
    channelId: string;
    status: "sent" | "skipped" | "error";
    message: string;
    targetId?: string;
    targetLabel?: string;
};

export type ChannelTextReplyOptions = {
    cwd: string;
    agentId?: string;
    channelId: string;
    participantId: string;
    prompt: string;
    systemPrompt?: string;
    timeoutMs: number;
    modelPatterns?: string[];
    sessionPrefix?: string;
    sessionScope?: string;
    workerEnv?: string;
};

export type ChannelReply = {
    text: string;
    attachments: ChannelAttachment[];
};

export type ChannelControlOptions = {
    cwd: string;
    agentId?: string;
    channelId: string;
    participantId: string;
    timeoutMs: number;
    modelPatterns?: string[];
    sessionPrefix?: string;
    sessionScope?: string;
    workerEnv?: string;
};

export type ChannelTurnContext = {
    systemPrompt?: string;
};

export type ChannelSlashCommand = {
    name: ChannelSlashCommandName;
    args: string;
};

export type ChannelSlashCommandName = "help" | "new" | "reset" | "stop" | "compact";

export type ExtensionResource = {
    kind: ExtensionKind;
    path: string;
    scope: ExtensionInstallationScope;
    enabled: boolean;
    manifest: UiExtensionManifest;
    error?: string;
};

export type UiExtensionManifest = {
    id: string;
    name?: string;
    description?: string;
    version?: string;
    lifecycle: UiPluginLifecycle;
    format: "plugin" | "app" | "none";
    manifestPath?: string;
    skills: string[];
    /** Named private data roots, filtered by installation scope at authorization time. */
    dataScopes: ExtensionDataScope[];
    installationScope?: ExtensionInstallationScope;
    runtimeEntries: string[];
    projectServices: Record<string, UiExtensionProjectService>;
    serverApis: Record<string, UiExtensionServerApi>;
    configPanel?: UiPluginConfigPanel;
    uiPanels: UiPluginPanel[];
    secrets?: UiPluginSecrets;
    secretProvider?: UiPluginSecretProvider;
    mcp?: UiPluginMcpManifest;
    channels: Record<string, UiPluginChannel>;
    contracts?: Record<string, string[]>;
    toolMetadata: Record<string, UiPluginToolMetadata>;
    activation?: UiPluginActivation;
    capabilitySets: UiPluginCapabilitySet[];
    configSchema?: JsonValue;
    uiHints: Record<string, UiPluginConfigUiHint>;
};

export type UiPluginLifecycle = "static" | "lazy" | "project";

export type UiExtensionProjectService = {
    entry: string;
    /** Reference to a declared HTTP business backend; start/run/stop are paths. */
    api?: string;
    start: string;
    stop?: string;
    network?: "allow" | "deny";
    mode?: "continuous" | "scheduled";
    run?: string;
};

export type UiExtensionServerApi = {
    entry: string;
    handler: string;
    transport?: "json" | "http";
    process?: ExtensionBackendProcess;
    /** Node export accepting an HTTP upgrade. Process backends handle upgrades themselves. */
    websocket?: string;
};

/** Any language can serve this HTTP contract; language is an environment hint, not a permission. */
export type ExtensionBackendProcess = {
    /** Package-relative launch file. The child process still runs from the project root. */
    entry: string;
    /** Optional interpreter or command from the managed environment/PATH. Omit for native binaries. */
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    environment?: RuntimeEnvironmentDeclaration;
    readyTimeoutMs?: number;
};

export type UiPluginConfigPanel = ExtensionConfigPanel;

export type ExtensionConfigPanel = {
    entry: string;
    rpcEntry?: string;
    networkMethods?: string[];
    height?: number;
    timeoutMs?: number;
};

export type UiPluginPanel = {
    placement: "right";
    id: string;
    label: string;
    entry: string;
    icon?: string;
    order: number;
};

export type UiPluginSecrets = {
    permissions: UiPluginSecretPermission[];
};

export type UiPluginSecretPermission = {
    secretRef?: UiSecretRef;
    secretRefConfig?: string;
    secretRefProvider?: string;
    actions: string[];
};

export type UiSecretRef = {
    source: "provider";
    provider: string;
    id: string;
};

export type UiPluginSecretProvider = {
    provider: string;
    entry: string;
    factory: string;
};

export type UiPluginMcpManifest = {
    servers: Record<string, UiMcpServerConfig>;
};

export type UiPluginChannel = {
    label?: string;
    description?: string;
};

export type UiPluginToolMetadata = {
    optional?: boolean;
    aliases?: string[];
    authProviders?: string[];
};

export type UiPluginActivation = {
    onStartup?: boolean;
    onProviders?: string[];
    onAgentHarnesses?: string[];
    onCommands?: string[];
    onChannels?: string[];
    onRoutes?: string[];
    onConfigPaths?: string[];
    onCapabilities?: Array<"provider" | "channel" | "tool" | "hook">;
};

export type UiPluginCapabilitySet = {
    id: string;
    label?: string;
    description?: string;
    skills: string[];
    mcpServers: string[];
    tools: string[];
};

export type UiPluginConfigUiHint = ExtensionConfigHint;

/** Common settings contract. Apps and plugins keep separate manifests and namespaces. */
export type ExtensionConfigHint = {
    label?: string;
    help?: string;
    placeholder?: string;
    sensitive?: boolean;
    advanced?: boolean;
    multiline?: boolean;
    enumLabels?: Record<string, string>;
    itemEnumLabels?: Record<string, string>;
    modelKind?: "chat" | "embedding" | "imageGeneration" | "videoGeneration" | "textToSpeech" | "speechToText";
};

export type UiExtensionConfigState = ExtensionConfigState<JsonValue>;

export type ExtensionConfigState<T = unknown> = {
    system: Record<string, T>;
    global: Record<string, T>;
    project: Record<string, T>;
    globalEffective: Record<string, T>;
    effective: Record<string, T>;
    globalSettingsPath: string;
    projectSettingsPath: string;
};

export type ExtensionProjectServiceStartRequest = {
    cwd: string;
    projectDir: string;
    extensionId: string;
    extensionKind: ExtensionKind;
    serviceId: string;
    pinory: PinoryHostApi;
};

export type ExtensionProjectServiceStopRequest = ExtensionProjectServiceStartRequest & {
    reason: "reload" | "shutdown";
};

export type ExtensionServerApiRequest = {
    body: Record<string, unknown>;
    signal?: AbortSignal;
    context: {
        projectDir: string;
        agentDir: string;
        extensionId: string;
        apiId: string;
        extensionKind: ExtensionKind;
        pinory: PinoryHostApi;
        request?: import("node:http").IncomingMessage;
        response?: import("node:http").ServerResponse;
        socket?: import("node:stream").Duplex;
        head?: Buffer;
        url?: URL;
        onResourcesChanged?: () => Promise<void>;
    };
};

export type PluginResource = {
    path: string;
    scope: PluginScope;
    enabled: boolean;
    error?: string;
};

export type PluginScope = "system" | "global" | "project";

export type PluginTransactionPhase = {
    name: PluginTransactionPhaseName;
    status: "completed" | "failed" | "skipped";
    error?: string;
};

export type PluginTransactionPhaseName = "preflight" | "stage" | "validate" | "stop_resources" | "backup" | "activate" | "refresh" | "rollback" | "cleanup";

export type PinoryHostApiRegistry = {
    get: (options: {
        extensionId: string;
        cwd?: string;
        extensionKind?: ExtensionKind;
    }) => PinoryHostApi;
};

export type ExtensionServerApiHandler = (request: ExtensionServerApiRequest) => JsonValue | Promise<JsonValue>;
