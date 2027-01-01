// Editor support for the injected window.pinory. No runtime import or framework required.
export type ThemeScope = "apps" | "agents" | "sessions" | "projects" | "models" | "chat" |
  "capabilities" | "panels" | "previews" | "system" | "management" | "directory" | "processes";
export type SettingsId = "account" | "agent" | "permissions" | "skillManager" | "modelManager" |
  "projectStorage" | "applications" | "appearance";
export type ChatAction = "branches" | "system" | "transfer" | "fork" | "compact" | "cancelBranch" |
  "stop" | "pruning" | "review" | "earlier" | "latest" | "file" | "image";
export type AppAction = "details" | "refresh" | "reload" | "install";
export type AppView = `app:${string}`;
export type WorkspaceView = "directory" | "conversation" | "applications" | "inspector" | "settings" | AppView;
export type ThemeSurface = WorkspaceView | `controls:${AppView}` | "tabs" | "directory-backdrop" |
  "inspector-backdrop" | "conversation-content" | "conversation-body" | "conversation-tools" |
  "conversation-details" | "conversation-history" | "conversation-composer" | "conversation-editor" |
  "applications-content" | "inspector-content" | "settings-content";
export type LayoutValue = string | number | boolean | null | readonly LayoutValue[] | { readonly [key: string]: LayoutValue };
type Labels = Readonly<Record<string, string>>;
type Named = { id: string; name: string };
type Choice = Named & { active: boolean };
type Placement = "workspace" | "auxiliary";
type ReadonlyData<T> = { readonly [K in keyof T]: ReadonlyData<T[K]> };
export type ThemeProcess = {
  id: string; label: string; kind: "command" | "extension-worker" | "service";
  namespace: "host" | "container" | "runtime"; startedAt: number;
  state: "running" | "stopping" | "stop_failed";
  extension?: { kind: "app" | "plugin"; id: string }; sessionId?: string;
  timeoutMs?: number; background?: boolean; sharedGroupId?: string;
};
export type ThemeProcessChild = { pid: number; parentPid?: number; name: string; rssBytes?: number; cpuTimeMs?: number };
export type ThemeProcessSample = {
  id: string; sampledAt: number; rssBytes?: number; cpuTimeMs?: number; membership?: string;
  processCount?: number; children?: ThemeProcessChild[]; truncated?: boolean;
  cpu?: number; childCpu?: { pid: number; percent: number }[];
};
export type ThemeProcessState = {
  open: boolean; hostPanel?: boolean; loading: boolean; sampled: boolean; failed: boolean; stopFailed: boolean;
  processes: ThemeProcess[]; samples: ThemeProcessSample[]; expanded: string[];
  pendingStop?: string; paged: boolean; nextCursor?: string;
};

export type ThemeSnapshot = ReadonlyData<{
  theme: string; language: string; messages: Labels; mode: "light" | "dark"; colors: Labels;
  narrow: boolean; standalone: boolean; immersive: boolean; sidebar: boolean; companion: boolean;
  inspector: boolean; inspectorAvailable: boolean; preview: boolean; hasPreviews: boolean;
  preferences: {
    language?: string; palette?: string; wallpaper?: string | null; backgroundColor?: string;
    layout?: { wide?: Labels; narrow?: Labels };
  };
  state: Record<string, LayoutValue | undefined>; writable: boolean;
  error?: "themeLayoutReadFailed" | "themeLayoutWriteFailed";
  settings: SettingsId | ""; settingsRequest: number;
  settingsNavigation: {
    label: string; unsaved: string; dirty: boolean; busy: boolean;
    pages: { id: SettingsId; label: string; active: boolean; dirty: boolean; pending: number }[];
  };
  apps: (Named & { packageName: string; version?: string; pinned: boolean; loading: boolean; running: boolean })[];
  tabs: { id: AppView; app: string; name: string; active: boolean; dirty: boolean; failed: boolean;
    actions: AppAction[]; transition?: "refresh" | "reload" }[];
  launcher?: { view: "list" | "icons"; expanded: boolean; all: boolean; busy: boolean; error?: "catalog" | "preferences" | "app" };
  projects: (Choice & { mode?: "host-unrestricted" | "project-isolated"; selectable: boolean; canRename: boolean; canRemove: boolean })[];
  agents: (Choice & {
    description: string; kind: "agent" | "own" | "external"; state?: "private" | "live" | "paused" | "retired"; invitation: boolean; detached: boolean;
    canCreateBot: boolean; canRename: boolean; removal?: "delete" | "archive" | "remove";
  })[];
  management?: {
    createProject: boolean; createAgent: boolean; archived: (Named & { kind: "own" | "external" })[];
    botBudget?: { min: number; max: number }; agentsLoading: boolean; botUnavailable: boolean;
  };
  sessions: Choice[];
  directoryControls?: {
    compact: boolean; labels: Labels; project: string; localPicker: boolean; agentsLoading: boolean;
    canOpenAgentMenu: boolean; canOpenProjectMenu: boolean; menu?: "agents" | "projects";
    apps: { key: string; label: string; packageId: string; packageName: string }[];
    activeApp?: string; openingApp?: string;
    sessions?: {
      items: { id: string; title: string; depth: number; description: string; collapsible: boolean; collapsed: boolean }[];
      pinned: { id: string; title: string; depth: number }[];
      active?: string; loading: boolean; failed: boolean; pinFailed: boolean; cleanupPending: boolean;
      more: boolean; loadingMore: boolean; canPin: boolean; canRename: boolean; canDelete: boolean;
      renaming?: string | null; deleting?: string | null;
    };
  };
  directory?: {
    owner: string; query: string; page: number; previous: boolean; more: boolean;
    loading: boolean; loadingMore: boolean; failed: boolean; pinFailed: boolean;
    items: (Choice & { time: string; depth: number; pinned: boolean; canPin: boolean; canEdit: boolean;
      collapsible: boolean; collapsed: boolean })[];
  };
  models: (Choice & { provider: string })[];
  toolModels: (Named & { enabled: boolean; configured: boolean; status: string })[];
  capabilities?: {
    loading: boolean; failed: boolean;
    items: (Named & { kind: "skill" | "plugin" | "app" | "tool-set"; selected: boolean;
      availability: "available" | "plugin-disabled" | "metadata-pending" | "unavailable" })[];
  };
  chat?: {
    streaming: boolean; stopping: boolean; submitting: boolean; blank: boolean; loading: boolean;
    compacting: boolean; navigating: boolean; uploading: boolean; voiceInput: boolean; voiceOutput: boolean;
    earlier: boolean; loadingEarlier: boolean; showLatest: boolean;
    plan?: { done: number; total: number; finished: boolean };
    stream?: { seconds: number; tokens: number; tokensPerSecond: number | null };
    thinking: Choice[]; stats: { label: string; value: string }[]; panel: "branches" | "system" | null;
    branches: { id: string; role: string | null; active: boolean; onPath: boolean; depth: number }[];
    changes: number; additions: number; deletions: number; pruning: boolean;
  };
  processes?: ThemeProcessState;
  panels: (Choice & { kind: "review" | "extension" | "preview"; closable: boolean })[];
  previews: (Choice & { placement: Placement; loading: boolean; failed: boolean })[];
  system?: { brand: string; logo: "brand"; canRefresh: boolean; refreshing: boolean; refreshed: boolean;
    approvals: number; localPicker: boolean; mobile: boolean; bot: boolean; appError: boolean };
}>;

export type ThemeEvent =
  | { type: "snapshot"; snapshot: ThemeSnapshot; changes: Partial<ThemeSnapshot> }
  | { type: "focus" | "show" | "dismiss"; id: string }
  | { type: "image"; key: string; blob?: Blob }
  | { type: "operation"; command: string; id: string; ok: boolean; cancelled: boolean };
type Unsubscribe = () => void;
// Command results indicate dispatch, not completion. Observe operation and the next snapshot.
export interface ThemeSDK {
  readonly version: 1;
  snapshot(): ThemeSnapshot;
  subscribe(callback: (snapshot: ThemeSnapshot, event: ThemeEvent) => void): Unsubscribe;
  watch(keys: readonly (keyof ThemeSnapshot)[], callback: (snapshot: ThemeSnapshot, event: Extract<ThemeEvent, {type: "snapshot"}>) => void): Unsubscribe;
  t(key: string): string;
  image(name: string): string | undefined;
  views: {
    mount(name: ThemeSurface, element: HTMLElement, layer?: number): Unsubscribe;
    layout(): void;
    show(id: WorkspaceView): boolean;
    close(id: WorkspaceView): boolean;
  };
  apps: {
    list(): ThemeSnapshot["apps"];
    open(id: string): boolean;
    pin(id: string): boolean;
    reorder(id: string, target: string): boolean;
    tabs(): ThemeSnapshot["tabs"];
    select(id: AppView): boolean;
    close(id: AppView): boolean;
    action(id: AppView, action: AppAction): boolean;
    launcher(): ThemeSnapshot["launcher"];
    view(mode: "list" | "icons"): boolean;
    expand(expanded: boolean): boolean;
    showAll(all: boolean): boolean;
    errors(): boolean;
  };
  agents: {
    list(): ThemeSnapshot["agents"];
    select(id: string): boolean;
    create(name: string, description: string): boolean;
    rename(id: string, name: string): boolean;
    remove(id: string): boolean;
    restore(id: string): boolean;
    createBot(id: string, budget?: number): boolean;
  };
  sessions: {
    list(): ThemeSnapshot["sessions"];
    select(id: string): boolean;
    browse(owner: string, query?: string): boolean;
    directory(): ThemeSnapshot["directory"];
    more(): boolean;
    previous(): boolean;
    release(): void;
    open(owner: string, id: string): boolean;
    create(owner?: string): boolean;
    pin(owner: string, id: string, pinned: boolean): boolean;
    rename(owner: string, id: string, name: string): boolean;
    remove(owner: string, id: string): boolean;
    collapse(owner: string, id: string): boolean;
  };
  projects: {
    list(): ThemeSnapshot["projects"];
    select(id: string): boolean;
    create(name: string): boolean;
    fromFolder(): boolean;
    rename(id: string, name: string): boolean;
    remove(id: string): boolean;
  };
  panels: {
    list(): ThemeSnapshot["panels"];
    select(id: string): boolean;
    close(id: string): boolean;
  };
  previews: {
    list(): ThemeSnapshot["previews"];
    select(id: string): boolean;
    close(id: string): boolean;
    move(id: string, placement: Placement): boolean;
    retry(id: string): boolean;
  };
  chat: {
    status(): ThemeSnapshot["chat"];
    action(action: ChatAction): boolean;
    branch(id: string, summarize?: boolean): boolean;
    thinking(level: string): boolean;
  };
  processes: {
    state(): ThemeSnapshot["processes"];
    open(presentation?: "host" | "theme"): boolean;
    close(): boolean;
    toggle(id: string): boolean;
    stop(id: string): boolean;
    next(): boolean;
    first(): boolean;
  };
  capabilities: {
    browse(): boolean;
    directory(): ThemeSnapshot["capabilities"];
    toggle(id: string): boolean;
    release(): void;
  };
  system: {
    status(): ThemeSnapshot["system"];
    refresh(): boolean;
    approvals(): boolean;
    homeScreen(): boolean;
  };
  models: {
    list(): ThemeSnapshot["models"];
    select(id: string): boolean;
    tools(): ThemeSnapshot["toolModels"];
    manage(kind?: string): boolean;
  };
  settings: {
    pages(): ThemeSnapshot["settingsNavigation"]["pages"];
    status(): ThemeSnapshot["settingsNavigation"];
    open(page?: SettingsId): boolean;
    close(): boolean;
  };
  directory: {
    state(): ThemeSnapshot["directoryControls"];
    append(): boolean;
    menu(section: "agents" | "projects"): boolean;
    dismiss(): void;
    selectAgent(id: string): boolean;
    editSession(id: string, action: "rename" | "delete"): boolean;
    pinSession(id: string, pinned: boolean): boolean;
    collapseSession(id: string): boolean;
  };
  state: {
    get(key: string): LayoutValue | undefined;
    set(key: string, value: LayoutValue | undefined): void;
  };
  ready(): void;
}

declare global {
  interface Window { readonly pinory: ThemeSDK }
}
