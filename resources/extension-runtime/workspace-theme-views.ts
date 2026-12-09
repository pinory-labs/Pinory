import { z } from "zod";
import { uiThemeColorKeys } from "./ui-theme.ts";
import { checkThemeProgramBudget, checkThemePrograms, themeProgramName, themeProgramsSchema } from "./workspace-theme-program.ts";
import { workspaceThemeTextRef, type WorkspaceThemeText } from "./workspace-theme-text.ts";

const id = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const literal = z.string().max(100).regex(/^[^\p{Cc}\p{Cf}]*$/u);
const fields = z.enum(["name", "description", "type", "kind", "initial", "icon", "label", "note", "count",
  "active", "expanded", "running", "pending", "disabled", "pinned", "pinLabel", "dirty", "editing"]);
const binding = z.strictObject({ field: fields });
const iconValue = z.union([literal, binding]);
const value = z.union([literal, workspaceThemeTextRef, binding]);
const label = z.union([literal.min(1), workspaceThemeTextRef]);
const condition = z.strictObject({ field: fields, is: z.union([literal, z.boolean()]).optional() });
const pixels = (min: number, max: number) => z.number().int().min(min).max(max);
const color = z.union([z.enum([...uiThemeColorKeys, "transparent", "inherit"]), z.string().regex(/^#(?:[0-9a-f]{6}|[0-9a-f]{8})$/i)]);
const alignment = z.enum(["start", "center", "end", "stretch"]);
const look = z.strictObject({
  flow: z.enum(["row", "column", "grid", "stack", "column-grid"]).optional(),
  align: alignment.optional(), justify: z.enum(["start", "center", "end", "space-between"]).optional(),
  alignSelf: alignment.optional(), justifySelf: alignment.optional(),
  wrap: z.boolean().optional(), grow: z.boolean().optional(), columns: pixels(1, 12).optional(),
  width: z.union([pixels(16, 520), z.literal("fill")]).optional(),
  minHeight: pixels(0, 100).optional(), maxHeight: pixels(24, 520).optional(), rowHeight: pixels(24, 140).optional(),
  gap: pixels(0, 32).optional(), pad: pixels(0, 32).optional(),
  padInline: pixels(0, 36).optional(), padBlock: pixels(0, 36).optional(),
  radius: pixels(0, 32).optional(), stroke: color.optional(), ink: color.optional(), fill: color.optional(),
  hover: color.optional(), selected: color.optional(),
  shadow: z.enum(["small", "medium", "large"]).optional(), blur: pixels(0, 24).optional(),
  size: pixels(10, 32).optional(), weight: z.enum(["normal", "medium", "strong"]).optional(),
  iconSize: pixels(12, 64).optional(),
  lines: pixels(1, 4).optional(), overflow: z.enum(["x", "y"]).optional(),
  textAlign: z.enum(["start", "center", "end"]).optional(),
  textHalo: color.optional(),
});
export const workspaceViewArrangement = look.pick({
  flow: true, align: true, justify: true, wrap: true, grow: true, columns: true, width: true,
  minHeight: true, maxHeight: true, rowHeight: true, gap: true, pad: true, padInline: true, padBlock: true,
  size: true, iconSize: true, lines: true, textAlign: true,
});

type Base = { look?: string; when?: z.infer<typeof condition> };
export type WorkspaceViewValue = z.infer<typeof value>;
export type WorkspaceViewField = z.infer<typeof fields>;
export type WorkspaceViewLook = z.infer<typeof look>;
const datasets = z.enum(["entries", "projects", "applications", "windows", "shortcuts", "navigation", "sessions", "settings", "tabs", "commands"]);
export const workspaceSettingsKeys = ["account", "agent", "permissions", "extensions", "models", "projectStorage", "applications", "appearance"] as const;
const actions = z.enum(["open", "close", "dismiss", "new-session", "retry", "load-more", "pin", "rename", "delete", "undock"]);
const gestures = z.enum(["move"]);
const slots = z.enum(["sessions", "project-management", "session-editor",
  "chat-toolbar", "chat-transfer", "chat-statistics", "chat-details", "chat-history", "chat-composer",
  "composer-input", "composer-submit", "composer-tools",
  "window-title", "window-controls", "window-app-controls", "window-menu",
  "sidebar-toolbar", "sidebar-projects", "sidebar-sessions", "sidebar-apps", "sidebar-settings", "sidebar-lists",
  "inspector-tabs", "inspector-content", "app-menu"]);
const paging = z.strictObject({ look: id.optional(), buttonLook: id.optional(), previous: label, next: label });
const scene = z.strictObject({
  arrange: themeProgramName,
  width: pixels(16, 520), height: pixels(16, 520), gap: pixels(0, 32),
  edit: z.strictObject({
    move: themeProgramName, step: pixels(1, 240), instructions: label,
    data: id, commit: themeProgramName,
  }).optional(),
});
export type WorkspaceViewScene = z.infer<typeof scene>;
// Generic interface state can be used by controls as well as composed widgets.
const stateLiteral = z.union([z.boolean(), literal, z.number().min(-1e6).max(1e6), z.null()]);
const stateCondition = z.union([z.strictObject({ key: id, is: stateLiteral }), z.strictObject({ key: id, exists: z.boolean() })]);
const stateChange = z.union([
  z.strictObject({ key: id, value: stateLiteral.optional() }),
  z.strictObject({ key: id, program: themeProgramName }),
]);
export type WorkspaceViewSource = z.infer<typeof datasets>;
export type WorkspaceViewAction = z.infer<typeof actions>;
export type WorkspaceViewGesture = z.infer<typeof gestures>;
export type WorkspaceViewSlot = z.infer<typeof slots>;
export type WorkspaceViewNode = Base & { whenState?: z.infer<typeof stateCondition> } & (
  | { node: "box"; children: WorkspaceViewNode[] }
  | { node: "handle"; gesture: WorkspaceViewGesture; children: WorkspaceViewNode[] }
  | { node: "text"; value: WorkspaceViewValue; emphasis?: boolean }
  | { node: "icon"; value: z.infer<typeof iconValue> }
  | { node: "button"; action: WorkspaceViewAction; label?: WorkspaceViewValue; state?: "active" | "expanded" | "both";
      reveal?: "hover"; children: WorkspaceViewNode[] }
  | { node: "state-button"; change: z.infer<typeof stateChange>; label?: WorkspaceViewValue; children: WorkspaceViewNode[] }
  | { node: "list"; source: WorkspaceViewSource; filter?: z.infer<typeof condition>; label?: WorkspaceThemeText; limit?: number;
      scene?: WorkspaceViewScene; paging?: z.infer<typeof paging>; children: WorkspaceViewNode[]; empty?: WorkspaceViewNode[] }
  | { node: "menu"; label: WorkspaceViewValue; contentLook?: string; placement?: "above" | "below";
      align?: "start" | "center" | "end"; children: WorkspaceViewNode[]; trigger: WorkspaceViewNode[] }
  | { node: "search"; label: WorkspaceThemeText }
  | { node: "slot"; name: WorkspaceViewSlot }
);
const common = { look: id.optional(), when: condition.optional(), whenState: stateCondition.optional() };
const node: z.ZodType<WorkspaceViewNode> = z.lazy(() => z.discriminatedUnion("node", [
  z.strictObject({ node: z.literal("box"), ...common, children }),
  z.strictObject({ node: z.literal("handle"), ...common, gesture: gestures, children }),
  z.strictObject({ node: z.literal("text"), ...common, value, emphasis: z.boolean().optional() }),
  z.strictObject({ node: z.literal("icon"), ...common, value: iconValue }),
  z.strictObject({ node: z.literal("button"), ...common, action: actions, label: value.optional(),
    state: z.enum(["active", "expanded", "both"]).optional(), reveal: z.literal("hover").optional(), children }),
  z.strictObject({ node: z.literal("state-button"), ...common, change: stateChange, label: value.optional(), children }),
  z.strictObject({ node: z.literal("list"), ...common, source: datasets, filter: condition.optional(), label: label.optional(),
    limit: pixels(1, 48).optional(), paging: paging.optional(), scene: scene.optional(), children, empty: children.optional() }),
  z.strictObject({ node: z.literal("menu"), ...common, label: value, contentLook: id.optional(),
    placement: z.enum(["above", "below"]).optional(), align: z.enum(["start", "center", "end"]).optional(), children, trigger: children }),
  z.strictObject({ node: z.literal("search"), ...common, label }),
  z.strictObject({ node: z.literal("slot"), ...common, name: slots }),
]));
const children: z.ZodType<WorkspaceViewNode[]> = z.array(node).min(1).max(12);
const panel = z.strictObject({ label, look: id.optional(), children });
const bottom = panel.extend({ visibility: z.enum(["standalone", "always"]).optional() });
export const workspaceViewNames = ["rail", "project", "directory", "tasks", "shortcuts", "status", "bottom", "settings", "auxiliary", "recent",
  "chat", "bot-chat", "composer", "window", "sidebar", "inspector", "app-navigation"] as const;
export const workspaceViewSchema = z.strictObject({
  looks: z.record(id, look),
  state: z.array(id).min(1).max(16).optional(),
  programs: themeProgramsSchema.optional(),
  panels: z.strictObject({ rail: panel.optional(), project: panel.optional(), directory: panel.optional(),
    tasks: panel.optional(), shortcuts: panel.optional(), status: panel.optional(), bottom: bottom.optional(), settings: panel.optional(),
    auxiliary: panel.optional(), recent: panel.optional(), chat: panel.optional(), "bot-chat": panel.optional(), composer: panel.optional(),
    window: panel.optional(), sidebar: panel.optional(), inspector: panel.optional(), "app-navigation": panel.optional() }),
});
export type WorkspaceViews = z.infer<typeof workspaceViewSchema>;
export type WorkspaceViewPanel = z.infer<typeof panel>;
export type WorkspaceViewFields = Partial<Record<WorkspaceViewField, string | number | boolean>>;
type ViewCondition = z.infer<typeof condition>;
export const workspaceViewMatches = (condition: ViewCondition | undefined, fields: WorkspaceViewFields | undefined) =>
  !condition || (condition.is === undefined ? Boolean(fields?.[condition.field]) : fields?.[condition.field] === condition.is);

/** Bound recursion and expansion before the recursive schema sees untrusted JSON. */
export function checkWorkspaceViewBudget(input: unknown): void {
  if (!input || typeof input !== "object") return;
  const { panels, looks, programs } = input as Record<string, unknown>;
  checkThemeProgramBudget(programs);
  if (looks && typeof looks === "object" && Object.keys(looks).length > 96) throw new Error("界面样式数量超限");
  const stack: [unknown, number][] = [[panels, 0]];
  let count = 0;
  while (stack.length) {
    const [value, depth] = stack.pop()!;
    if (!value || typeof value !== "object") continue;
    if (depth > 18 || ++count > 620) throw new Error("界面结构过深或组件数量超限");
    for (const child of Object.values(value)) stack.push([child, depth + 1]);
  }
}

const panelSources: Partial<Record<typeof workspaceViewNames[number], readonly WorkspaceViewSource[]>> = {
  rail: ["entries"], project: ["entries", "projects"], directory: ["sessions"],
  tasks: ["windows", "applications"], shortcuts: ["shortcuts"], bottom: ["navigation", "shortcuts", "applications"], settings: ["settings"],
  auxiliary: ["tabs"], recent: ["sessions"],
  chat: ["commands"], "bot-chat": ["commands"], window: ["commands"], sidebar: ["commands"], inspector: ["tabs", "commands"],
  "app-navigation": ["windows", "commands"],
};
const panelSlots: Partial<Record<typeof workspaceViewNames[number], readonly WorkspaceViewSlot[]>> = {
  rail: ["project-management"], directory: ["sessions"],
  chat: ["chat-toolbar", "chat-transfer", "chat-statistics", "chat-details", "chat-history", "chat-composer"],
  "bot-chat": ["chat-toolbar", "chat-history", "chat-composer"],
  composer: ["composer-input", "composer-submit", "composer-tools"],
  window: ["window-title", "window-controls", "window-app-controls", "window-menu"],
  sidebar: ["sidebar-toolbar", "sidebar-projects", "sidebar-sessions", "sidebar-apps", "sidebar-settings", "sidebar-lists"],
  inspector: ["inspector-tabs", "inspector-content"], "app-navigation": ["app-menu"],
};
const essentialSlots: Partial<Record<typeof workspaceViewNames[number], readonly WorkspaceViewSlot[]>> = {
  chat: ["chat-history", "chat-composer"], composer: ["composer-input", "composer-submit", "composer-tools"],
  "bot-chat": ["chat-history", "chat-composer"],
  window: ["window-app-controls", "window-menu"], inspector: ["inspector-content"],
  "app-navigation": ["app-menu"],
};
const commandTypes: Partial<Record<typeof workspaceViewNames[number], readonly string[]>> = {
  chat: ["directory", "inspector", "branches", "system"],
  "bot-chat": ["directory", "back", "recommend", "settings"],
  window: ["close", "minimize", "maximize", "dock"],
  inspector: ["close"],
  "app-navigation": ["directory", "inspector"],
};
const inspectorTabTypes = ["chat", "review", "extension"] as const;
export function workspaceViewOffersCommand(panel: WorkspaceViewPanel | undefined, name: typeof workspaceViewNames[number],
  type: string, source: "commands" | "tabs" = "commands", current?: WorkspaceViewFields) {
  const rows = (source === "tabs" ? inspectorTabTypes : commandTypes[name] ?? []).map(type => ({ type }));
  const fields = rows.find(row => row.type === type);
  return Boolean(fields && workspaceViewOffers(panel, { source, action: "open", fields }, current, rows));
}

export function checkWorkspaceViewBindings(views: WorkspaceViews, issue: (path: (string | number)[], message: string) => void) {
  let expansion = 0;
  const state = new Set(views.state);
  if (state.size !== (views.state?.length ?? 0)) issue(["state"], "主题存储键不能重复");
  if (state.has("constructor") || state.has("prototype")) issue(["state"], "主题存储键使用了保留字");
  const programs = views.programs ?? {};
  checkThemePrograms(programs, (name, message) => issue(["programs", name], message));
  function needsProgram(name: string, length: number, at: (string | number)[]) {
    if (!Object.hasOwn(programs, name) || programs[name]!.args.length !== length)
      issue(at, "引用的规则不存在或与事件参数不符");
  }
  function check(nodes: WorkspaceViewNode[], path: (string | number)[], name: typeof workspaceViewNames[number],
    usedSlots: Set<WorkspaceViewSlot>, insideInteractive: boolean, listDepth: number, insideMenu: boolean, insideScene = false) {
    nodes.forEach((item, index) => {
      const at = [...path, index];
      if (item.look && !Object.hasOwn(views.looks, item.look)) issue([...at, "look"], "界面样式未声明");
      if (item.whenState && !state.has(item.whenState.key)) issue([...at, "whenState"], "主题存储键未声明");
      if (item.node === "state-button" && !state.has(item.change.key)) issue([...at, "change"], "主题存储键未声明");
      if (item.node === "state-button" && "program" in item.change) needsProgram(item.change.program, 1, [...at, "change", "program"]);
      if (insideInteractive && ["button", "state-button", "menu", "search", "slot", "list", "handle"].includes(item.node))
        issue(at, "按钮内部只能放展示组件");
      if (item.node === "handle" && (name !== "window" || insideMenu || listDepth || item.when || item.whenState))
        issue(at, "窗口移动把手只能放在标题栏常驻区域");
      if (insideScene && ["slot", "search", "menu"].includes(item.node)) issue(at, "画布项不能接管宿主组件或输入");
      if (item.node === "list" && listDepth) issue(at, "数据列表不能嵌套");
      if (item.node === "list" && !panelSources[name]?.includes(item.source)) issue(at, "此界面不提供该数据集");
      if (item.node === "list" && item.scene) {
        const { arrange, edit } = item.scene;
        const path = [...at, "scene"];
        if (item.paging || !item.label || insideMenu) issue(path, "画布需要列表名称，且不能与分页或菜单组合");
        needsProgram(arrange, 5, [...path, "arrange"]);
        if (edit) {
          if (!state.has(edit.data)) issue([...path, "edit", "data"], "主题存储键未声明");
          needsProgram(edit.move, 6, [...path, "edit", "move"]);
          needsProgram(edit.commit, 3, [...path, "edit", "commit"]);
        }
      }
      if (item.node === "list" && item.paging) {
        if (!item.limit) issue(at, "分页列表必须设置每页数量");
        for (const key of ["look", "buttonLook"] as const) {
          const look = item.paging[key];
          if (look && !Object.hasOwn(views.looks, look)) issue([...at, "paging", key], "分页样式未声明");
        }
      }
      if (item.node === "menu" && insideMenu) issue(at, "菜单不能嵌套");
      if (item.node === "menu" && listDepth) issue(at, "弹出菜单不能放在重复数据项中");
      if (item.node === "slot") {
        const allowed = item.name === "session-editor" ? name === "directory" && listDepth === 1
          : !listDepth && Boolean(panelSlots[name]?.includes(item.name));
        if (!allowed || usedSlots.has(item.name))
          issue(at, "此宿主视图只能在所属面板挂载一次");
        if (essentialSlots[name]?.includes(item.name) && (insideMenu || item.when || item.whenState))
          issue(at, "必要的宿主视图不能隐藏或放在菜单内");
        usedSlots.add(item.name);
      }
      if (item.node === "menu" && item.contentLook && !Object.hasOwn(views.looks, item.contentLook))
        issue([...at, "contentLook"], "菜单样式未声明");
      if (item.node === "search" && !insideMenu && name !== "directory") issue(at, "搜索需要放在菜单或会话目录内");
      if ("children" in item) check(item.children, [...at, "children"], name, usedSlots, insideInteractive || item.node === "button" || item.node === "state-button" || item.node === "handle",
        listDepth + Number(item.node === "list"), insideMenu || item.node === "menu", insideScene || item.node === "list" && Boolean(item.scene));
      if (item.node === "menu") check(item.trigger, [...at, "trigger"], name, usedSlots, true, listDepth, insideMenu, insideScene);
      if (item.node === "list" && item.empty) check(item.empty, [...at, "empty"], name, usedSlots, false, listDepth, insideMenu, insideScene);
    });
  }
  function cost(nodes: WorkspaceViewNode[]): number {
    return nodes.reduce((total, node) => total + 1 + (node.node === "list"
      ? Math.max((node.limit ?? 48) * cost(node.children), cost(node.empty ?? []))
      : ("children" in node ? cost(node.children) : 0) + (node.node === "menu" ? cost(node.trigger) : 0)), 0);
  }
  for (const name of workspaceViewNames) {
    const panel = views.panels[name];
    if (!panel) continue;
    if (panel.look && !Object.hasOwn(views.looks, panel.look)) issue(["panels", name, "look"], "界面样式未声明");
    const path = ["panels", name];
    const used = new Set<WorkspaceViewSlot>();
    check(panel.children, [...path, "children"], name, used, false, 0, false);
    const slots = (required: readonly WorkspaceViewSlot[]) => {
      for (const slot of required) {
        if (!workspaceViewOffers(panel, { slot })) issue(path, `缺少始终可用的宿主视图：${slot}`);
      }
    };
    slots(essentialSlots[name] ?? []);
    const offers = (type: string, source?: "commands" | "tabs", current?: WorkspaceViewFields) =>
      workspaceViewOffersCommand(panel, name, type, source, current);
    const commands = (types: readonly string[], source?: "commands" | "tabs") => {
      for (const type of types) if (!offers(type, source)) issue(path, `缺少操作入口：${type}`);
    };
    if (name === "chat") {
      if (used.has("chat-toolbar") && (used.has("chat-transfer") || used.has("chat-statistics") || offers("branches") || offers("system")))
        issue(path, "完整聊天工具栏不能和其内部组件一起使用");
      if (used.has("chat-toolbar") || offers("branches") || offers("system")) slots(["chat-details"]);
    }
    if (name === "bot-chat") {
      const toolbar = workspaceViewOffers(panel, { slot: "chat-toolbar" });
      for (const type of commandTypes[name]!) {
        const identities = type === "recommend" ? ["internal"] : ["internal", "external"];
        const available = identities.every(kind => offers(type, "commands", { type: kind }));
        if (!toolbar && !available) issue(path, `缺少操作入口：${type}`);
        if (used.has("chat-toolbar") && identities.some(kind => offers(type, "commands", { type: kind })))
          issue(path, "完整 Bot 工具栏不能和其内部操作一起使用");
      }
    }
    if (name === "window") {
      if (!workspaceViewOffers(panel, { slot: "window-title" }) && !workspaceViewOffers(panel, { gesture: "move" }))
        issue(path, "缺少始终可用的窗口移动把手");
      if (!workspaceViewOffers(panel, { slot: "window-controls" })) {
        for (const type of ["close", "minimize", "maximize"]) {
          const missing = ["agent", "app", "settings"].some(kind => [false, true].some(active =>
            [false, true].some(dirty => !offers(type, "commands", { type: kind, active, dirty }))));
          if (missing) issue(path, `缺少操作入口：${type}`);
        }
      }
    }
    if (name === "sidebar" && used.has("sidebar-lists") && (used.has("sidebar-sessions") || used.has("sidebar-apps")))
      issue(path, "组合目录列表不能与单独的会话或应用列表一起使用");
    if (name === "inspector" && !workspaceViewOffers(panel, { slot: "inspector-tabs" })) {
      commands(inspectorTabTypes, "tabs");
      commands(["close"]);
    }
    if (name === "app-navigation") {
      commands(["directory", "inspector"]);
      const rows = [false, true].flatMap(active => [false, true].map(dirty => ({ active, type: "app", dirty })));
      if (rows.some(fields => (["open", "close"] as const).some(action => !workspaceViewOffers(panel, {
        source: "windows", action, fields,
      }, undefined, rows)))) issue(path, "已打开的应用需要切换和关闭入口");
    }
    expansion += cost(panel.children);
  }
  if (expansion > 6500) issue(["panels"], "展开后的界面组件数量超限");
}

/** Evaluate visibility on a representative row, following the same data bindings as the renderer. */
export function workspaceViewOffers(
  panel: WorkspaceViewPanel | undefined,
  target: { source?: WorkspaceViewSource; action?: WorkspaceViewAction; slot?: WorkspaceViewSlot; gesture?: WorkspaceViewGesture; fields?: WorkspaceViewFields },
  current?: WorkspaceViewFields,
  sourceRows?: readonly WorkspaceViewFields[],
): boolean {
  const visit = (nodes: WorkspaceViewNode[], fields: WorkspaceViewFields | undefined, source?: WorkspaceViewSource): boolean =>
    nodes.some(node => {
      if (!workspaceViewMatches(node.when, fields) || node.whenState) return false;
      if (node.node === "list") {
        if (node.source !== target.source || !workspaceViewMatches(node.filter, target.fields)) return false;
        const matchingRows = sourceRows?.filter(row => workspaceViewMatches(node.filter, row));
        if (matchingRows && (!target.fields || !(node.limit && !node.paging ? matchingRows.slice(0, node.limit) : matchingRows).includes(target.fields))) return false;
        return visit(node.children, target.fields, node.source);
      }
      if (node.node === "slot") return node.name === target.slot;
      if (node.node === "handle") return node.gesture === target.gesture;
      if (node.node === "button") return node.action === target.action && source === target.source;
      return (node.node === "box" || node.node === "menu" && !target.slot && !target.gesture) && visit(node.children, fields, source);
    });
  return Boolean(panel && visit(panel.children, current));
}
