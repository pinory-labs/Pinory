import { z } from "zod";
import { uiThemeColorKeys, type UiThemeColorKey } from "./ui-theme.ts";
import { checkWorkspaceViewBindings, checkWorkspaceViewBudget, workspaceSettingsKeys, workspaceViewArrangement, workspaceViewOffers, workspaceViewOffersCommand, workspaceViewSchema } from "./workspace-theme-views.ts";
import { checkWorkspaceThemeLocalization, workspaceThemeLocalization, workspaceThemeTextRef, workspaceThemeTranslator } from "./workspace-theme-text.ts";
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";

export const workspaceThemeFileLimit = 48 * 1024;
export const workspaceThemeAssetLimit = 4 * 1024 * 1024;
export const workspaceThemePreviewLimit = 384 * 1024;
export const workspaceThemeAssetsLimit = 8 * 1024 * 1024;
export const workspaceThemeZipLimit = workspaceThemeAssetsLimit + 128 * 1024;
const image = z.string().max(120).regex(/^assets\/(?:[a-z0-9]+(?:[-_][a-z0-9]+)*\/)*[a-z0-9]+(?:[-_][a-z0-9]+)*\.png$/);
const stylesheet = z.string().max(120).regex(/^styles\/[a-z0-9]+(?:[-_][a-z0-9]+)*\.css$/);
export const workspaceThemeId = /^[a-z][a-z0-9-]{0,47}$/;
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const optionalColor = color.optional();
const palette = z.strictObject(Object.fromEntries(uiThemeColorKeys.map(key => [key, optionalColor])) as
  Record<UiThemeColorKey, typeof optionalColor>);
const label = z.union([z.string().min(1).max(48).regex(/^(?!\s)[^\p{Cc}\p{Cf}]+(?<!\s)$/u), workspaceThemeTextRef]);
const optionId = z.string().regex(workspaceThemeId);
const wallpaperChoice = z.strictObject({ id: optionId, name: label, asset: image });
const paletteChoice = z.strictObject({
  id: optionId, name: label, mode: z.enum(["light", "dark"]),
  colors: palette.optional(), wide: palette.optional(), narrow: palette.optional(),
});
const uniqueIds = (items: readonly { id: string }[]) => new Set(items.map(item => item.id)).size === items.length;
const screen = z.enum(["wide", "narrow"]);
const layoutSelections = z.record(optionId, optionId).refine(items => Object.keys(items).length <= 6, "排版设置数量超限");
export const workspaceThemePreferencesSchema = z.strictObject({
  palette: optionId.optional(), wallpaper: optionId.nullable().optional(), backgroundColor: color.optional(),
  layout: z.partialRecord(screen, layoutSelections).optional(),
});
export type WorkspaceThemePreferences = z.infer<typeof workspaceThemePreferencesSchema>;
const listOptions = {
  title: label.optional(),
  display: z.enum(["menu", "inline", "list", "cards", "rail"]),
  limit: z.number().int().min(1).max(12).optional(),
  onSelect: z.union([
    z.strictObject({ menu: z.enum(["keep", "close"]).optional(), page: optionId.optional() }),
    z.strictObject({ menu: z.enum(["keep", "close"]).optional(), stay: z.literal(true) }),
  ]).optional(),
};
const view = z.discriminatedUnion("block", [
  z.strictObject({ block: z.literal("project") }),
  z.strictObject({ block: z.literal("chat") }),
  z.strictObject({ block: z.literal("back") }),
  z.strictObject({ block: z.literal("settings") }),
  z.strictObject({ block: z.literal("changes") }),
  z.strictObject({ block: z.literal("activity") }),
  z.strictObject({ block: z.literal("agents"), ...listOptions }),
  z.strictObject({ block: z.literal("sessions"), ...listOptions, display: z.enum([...listOptions.display.options, "custom"]) }),
  z.strictObject({ block: z.literal("apps"), ...listOptions, source: z.enum(["pinned", "available"]).optional() }),
  z.strictObject({ block: z.literal("projects"), ...listOptions }),
  z.strictObject({ block: z.literal("link"), label, page: optionId }),
]);
// Two explicit levels keep the same limits in the published JSON Schema and
// in the host/marketplace parser, even for deeply nested untrusted input.
const group = <T extends z.ZodType>(child: T) => z.strictObject({
  container: z.enum(["row", "column"]),
  children: z.array(child).min(1).max(3),
});
const regionItem = z.union([view, group(z.union([view, group(view)]))]);
const region = z.array(regionItem).min(1).max(8);
const regions = z.strictObject({ top: region.optional(), bottom: region.optional() });
export type WorkspaceBlockView = z.infer<typeof view>;
export type WorkspaceRegionItem = z.infer<typeof regionItem>;
export type WorkspaceRegions = z.infer<typeof regions>;

export function* workspaceRegionViews(items: readonly WorkspaceRegionItem[] = []): Generator<WorkspaceBlockView> {
  for (const item of items) {
    if ("block" in item) yield item;
    else yield* workspaceRegionViews(item.children);
  }
}

export function workspaceRegionHasBlock(items: readonly WorkspaceRegionItem[] | undefined, block: WorkspaceBlockView["block"]): boolean {
  for (const view of workspaceRegionViews(items)) if (view.block === block) return true;
  return false;
}

export const workspaceSurfaces = ["directory", "conversation", "applications", "inspector", "settings"] as const;
export type WorkspaceSurface = typeof workspaceSurfaces[number];
export const workspaceDirectorySections = ["toolbar", "projects", "sessions", "apps", "settings"] as const;
export type WorkspaceDirectorySection = typeof workspaceDirectorySections[number];
const directorySections = z.array(z.union([
  z.strictObject({ section: z.enum(workspaceDirectorySections) }),
  z.strictObject({ content: region }),
])).min(workspaceDirectorySections.length).max(10).superRefine((sections, ctx) => {
  const native = sections.flatMap(item => "section" in item ? [item.section] : []);
  if (native.length !== workspaceDirectorySections.length || new Set(native).size !== native.length) {
    ctx.addIssue({ code: "custom", message: "每个内置目录分区必须出现一次" });
  }
});
export type WorkspaceDirectorySections = z.infer<typeof directorySections>;
const cellBounds = {
  column: z.number().int().min(1).max(8),
  row: z.number().int().min(1).max(8),
  columns: z.number().int().min(1).max(8).optional(),
  rows: z.number().int().min(1).max(8).optional(),
};
const track = z.union([
  z.literal("auto"),
  z.strictObject({ weight: z.number().int().min(1).max(12) }),
  z.strictObject({ pixels: z.number().int().min(32).max(560) }),
]);
const tracks = z.array(track).min(1).max(8);
const gridGeometry = {
  columns: tracks, rows: tracks,
  gap: z.number().int().min(0).max(32).optional(),
  inset: z.number().int().min(0).max(48).optional(),
};
const contentCell = z.strictObject({ ...cellBounds, content: region, title: label.optional(), frame: z.enum(["none"]).optional() });
const gridPage = z.strictObject({
  id: optionId, name: label,
  ...gridGeometry,
  cells: z.array(z.union([
    z.strictObject({ ...cellBounds, surface: z.literal("directory"), sections: directorySections.optional() }),
    z.strictObject({ ...cellBounds, surface: z.enum(["conversation", "applications", "inspector", "settings"]) }),
    contentCell,
  ])).min(1).max(16),
});
const canvas = z.strictObject({ ...gridGeometry, cells: z.array(contentCell).min(1).max(16) });
const grid = z.strictObject({ initial: optionId, pages: z.array(gridPage).min(1).max(12) });
export type WorkspaceGrid = z.infer<typeof grid>;
export type WorkspaceGridPage = z.infer<typeof gridPage>;
export type WorkspaceGridCell = WorkspaceGridPage["cells"][number];
export type WorkspaceGridTrack = z.infer<typeof track>;
export type WorkspaceCanvas = z.infer<typeof canvas>;

const edge = z.enum(["start", "end"]);
const shortcuts = z.array(z.enum(["chat", "project", "settings", "pinned-apps"])).max(4)
  .refine(values => new Set(values).size === values.length, "快捷入口不能重复");
const taskItems = z.array(z.enum(["applications", "conversation", "settings", "windows", "inspector", "approvals"])).min(1).max(6)
  .refine(values => new Set(values).size === values.length, "任务栏部件不能重复");
const chrome = z.discriminatedUnion("view", [
  z.strictObject({ view: z.literal("status") }),
  z.strictObject({ view: z.literal("shortcuts"), items: shortcuts, display: z.enum(["grid", "column"]),
    avoid: z.array(z.enum(["agents", "tasks", "canvas"])).min(1).max(3).optional() }),
  z.strictObject({ view: z.literal("agents"), edge, panel: z.enum(["start", "end", "inline"]) }),
  z.strictObject({ view: z.literal("tasks"), display: z.enum(["floating", "bar"]), items: taskItems }),
  z.strictObject({ view: z.literal("dock"), edge, target: z.literal("conversation"), resizable: z.boolean().optional() }),
]);
const workspaceRules = {
  "agent.select": { facts: ["expanded"], actions: ["directory.show", "directory.hide", "conversation.open"] },
  "session.opened": { facts: [], actions: ["directory.hide", "view.dock"] },
  "task.activate": { facts: ["front"], actions: ["view.focus", "view.minimize"] },
  "window.drop": { facts: [], actions: ["view.dock"] },
  "dock.release": { facts: ["manually-opened"], actions: ["view.undock", "dock.keep", "dock.hide"] },
} as const;
type WorkspaceEvent = keyof typeof workspaceRules;
type WorkspaceFact = typeof workspaceRules[WorkspaceEvent]["facts"][number];
const actions = z.enum(["directory.show", "directory.hide", "conversation.open", "view.focus", "view.minimize",
  "view.dock", "view.undock", "dock.keep", "dock.hide"]);
const rule = z.strictObject({
  event: z.enum(["agent.select", "session.opened", "task.activate", "window.drop", "dock.release"]),
  when: z.strictObject({ fact: z.enum(["expanded", "front", "manually-opened"]), is: z.boolean() }).optional(),
  then: z.array(actions).min(1).max(3),
});
export type WorkspaceInteractionRule = z.infer<typeof rule>;
export function workspaceInteractionActions(
  rules: readonly WorkspaceInteractionRule[] = [],
  event: WorkspaceEvent,
  facts: Partial<Record<WorkspaceFact, boolean>> = {},
): readonly z.infer<typeof actions>[] {
  return rules.find(item => item.event === event && (!item.when || facts[item.when.fact] === item.when.is))?.then ?? [];
}
const layoutOptions = z.array(z.strictObject({
  id: optionId, name: label,
  choices: z.array(z.strictObject({
    id: optionId, name: label,
    looks: z.record(z.string().regex(/^[a-z][a-z0-9-]{0,31}$/), workspaceViewArrangement).optional(),
  })).min(2).max(6).refine(uniqueIds, "排版选项 ID 不能重复"),
})).min(1).max(6).refine(uniqueIds, "排版设置 ID 不能重复");
const variant = z.strictObject({
  layout: z.strictObject({
    directory: directorySections.optional(),
    grid: grid.optional(),
    windows: z.literal(true).optional(),
    canvas: canvas.optional(),
    chrome: z.array(chrome).max(5).optional(),
    interactions: z.array(rule).max(12).optional(),
  }),
  density: z.enum(["standard", "compact"]).optional(),
  ui: workspaceViewSchema.optional(),
  layoutOptions: layoutOptions.optional(),
  regions: regions.optional(),
  wallpaper: image.optional(),
  stylesheet: stylesheet.optional(),
});

export const workspaceThemeSchema = z.strictObject({
  format: z.literal("pinory-workspace-theme"),
  schemaVersion: z.literal(3),
  id: z.string().regex(workspaceThemeId),
  name: label,
  localization: workspaceThemeLocalization.optional(),
  wide: variant.optional(),
  narrow: variant.optional(),
  previews: z.strictObject({ wide: image.optional(), narrow: image.optional() }).optional(),
  palettes: z.array(paletteChoice).min(1).max(12).refine(uniqueIds, "配色 ID 不能重复").optional(),
  customization: z.strictObject({
    backgroundColor: z.literal(true).optional(),
    wallpapers: z.array(wallpaperChoice).max(12).refine(uniqueIds, "壁纸 ID 不能重复").optional(),
  }).optional(),
}).superRefine((theme, ctx) => {
  checkWorkspaceThemeLocalization(theme, (path, message) => ctx.addIssue({ code: "custom", path, message }));
  if (!theme.wide && !theme.narrow) ctx.addIssue({ code: "custom", message: "至少声明 wide 或 narrow" });
  for (const side of ["wide", "narrow"] as const) {
    const variant = theme[side];
    if (!variant) {
      if (theme.previews?.[side]) ctx.addIssue({ code: "custom", path: ["previews", side], message: "预览需要对应的屏幕布局" });
      continue;
    }
    const layout = variant.layout;
    const composition = layout.grid;
    const pages = new Map(composition?.pages.map(page => [page.id, page]));
    const firstPlacement = new Map<WorkspaceSurface, string>();
    const routes = new Map<string | null, Set<string>>();
    const surfaceRoutes: { source: string | null; surface: WorkspaceSurface }[] = [];
    function route(source: string | null, target: string) {
      let outgoing = routes.get(source);
      if (!outgoing) routes.set(source, outgoing = new Set());
      outgoing.add(target);
    }
    const blockSurfaces: Partial<Record<WorkspaceBlockView["block"], WorkspaceSurface>> = {
      project: "directory", projects: "directory", chat: "conversation", sessions: "conversation",
      agents: "conversation", apps: "applications", changes: "inspector", settings: "settings",
    };
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path: [side, ...path], message });
    if (variant.ui) checkWorkspaceViewBindings(variant.ui, (path, message) => issue(["ui", ...path], message));
    variant.layoutOptions?.forEach((option, groupIndex) => option.choices.forEach((choice, index) => {
      for (const name of Object.keys(choice.looks ?? {})) {
        if (!variant.ui || !Object.hasOwn(variant.ui.looks, name))
          issue(["layoutOptions", groupIndex, "choices", index, "looks", name], "只能调整已声明的界面样式");
      }
    }));
    const nodes = new Set<string>();
    const taskbar = layout.chrome?.find(item => item.view === "tasks");
    const agentList = layout.chrome?.find(item => item.view === "agents");
    for (const [index, node] of (layout.chrome ?? []).entries()) {
      if (nodes.has(node.view)) issue(["layout", "chrome", index], "工作区部件不能重复");
      nodes.add(node.view);
    }
    if (layout.windows && (composition || side === "narrow")) issue(["layout", "windows"], "浮动窗口需要独立的宽屏画布");
    if (!layout.windows && (layout.canvas || nodes.size || layout.interactions?.length)) issue(["layout"], "画布部件和事件需要浮动窗口");
    if (layout.directory && (layout.windows || composition)) issue(["layout", "directory"], "分栏目录只能用于分栏；网格的目录分区请放在格子内");
    if (layout.windows && (!taskbar?.items.includes("windows") || !taskbar.items.includes("settings") ||
      !taskbar.items.includes("applications") || (!agentList && !taskbar.items.includes("conversation")))) {
      issue(["layout", "chrome"], "窗口布局必须提供应用、会话、设置和已打开窗口的入口");
    }
    if (nodes.has("dock") && !taskbar?.items.includes("inspector")) issue(["layout", "chrome"], "停靠区需要可操作的面板入口");
    if (!nodes.has("dock") && taskbar?.items.includes("inspector")) issue(["layout", "chrome"], "面板入口需要停靠区");
    const panels = variant.ui?.panels;
    const uiIssue = (name: string, message: string) => issue(["ui", "panels", name], message);
    if (panels?.window && !layout.windows) uiIssue("window", "窗口标题栏需要浮动窗口布局");
    if (panels?.window && nodes.has("dock") && [false, true].some(active =>
        !workspaceViewOffersCommand(panels.window, "window", "dock", "commands", { type: "agent", active, dirty: false })))
      uiIssue("window", "窗口需要可用键盘操作的停靠入口");
    if (panels?.sidebar && layout.directory) uiIssue("sidebar", "只能声明一份分栏目录");
    for (const name of ["tasks", "shortcuts", "status"] as const) {
      if (nodes.has(name) && !panels?.[name]) uiIssue(name, "已放置的界面部件需要声明渲染模板");
    }
    if (taskbar && panels?.tasks) {
      if (!workspaceViewOffers(panels.tasks, { source: "applications", action: "open", fields: { active: false, disabled: false } }))
        uiIssue("tasks", "任务栏需要能打开应用");
      for (const kind of ["conversation", "settings", "windows", "inspector"] as const) {
        if (!taskbar.items.includes(kind) || (kind === "conversation" && agentList)) continue;
        const type = kind === "inspector" ? "toggle" : "action";
        if (![false, true].every(active => workspaceViewOffers(panels.tasks, {
          source: "windows", action: "open", fields: { type, kind, active, expanded: active, running: active || kind === "windows" },
        }))) uiIssue("tasks", `任务栏缺少 ${kind} 的操作入口`);
      }
    }
    if (agentList) {
      if (!panels?.rail || !workspaceViewOffers(panels.rail, { source: "entries", action: "open" }) ||
        !workspaceViewOffers(panels.rail, { slot: "project-management" }) ||
        !workspaceViewOffers(panels.project, { source: "entries", action: "open", fields: { type: "project" } }) ||
        !workspaceViewOffers(panels.project, { source: "entries", action: "open", fields: { type: "manage" } }))
        uiIssue("rail", "助手栏需要能选择助手、切换项目并打开助手管理");
      if (layout.interactions?.some(binding => binding.then.includes("directory.show")) &&
        (!workspaceViewOffers(panels?.directory, { action: "new-session" }) ||
          !workspaceViewOffers(panels?.directory, { source: "sessions", action: "open", fields: { editing: false } })))
        uiIssue("directory", "会话面板需要能打开历史和新会话");
    }
    if (panels?.bottom && (layout.windows || composition || variant.regions?.bottom))
      uiIssue("bottom", "同一布局不能有两份底部导航");
    if (panels?.bottom) {
      for (const type of ["directory", "close", "chat"]) {
        if (!workspaceViewOffers(panels.bottom, { source: "navigation", action: "open", fields: { type } },
          { active: type !== "directory" }))
          uiIssue("bottom", `底栏缺少 ${type} 的操作入口`);
      }
    }
    if (panels?.settings) {
      const missing = new Set<string>();
      for (const active of workspaceSettingsKeys) {
        for (const hasChanges of [false, true]) {
          const rows = workspaceSettingsKeys.map(type => ({ type, active: active === type, disabled: false,
            dirty: hasChanges && (type === "agent" || type === "applications" || type === "permissions"),
            pending: hasChanges && type === "permissions", count: hasChanges && type === "permissions" ? 1 : 0,
          }));
          for (const fields of rows) {
            if (!workspaceViewOffers(panels.settings, { source: "settings", action: "open", fields }, undefined, rows)) missing.add(fields.type);
          }
        }
      }
      if (missing.size) uiIssue("settings", `设置导航缺少入口：${[...missing].join("、")}`);
    }
    if (panels?.auxiliary) {
      const docked = { active: true };
      if (!nodes.has("dock") || !workspaceViewOffers(panels.auxiliary, { action: "dismiss" }, docked) ||
        !workspaceViewOffers(panels.auxiliary, { action: "undock" }, docked) ||
        !["chat", "review"].every(type => workspaceViewOffers(panels.auxiliary,
          { source: "tabs", action: "open", fields: { type } }, docked))) {
        uiIssue("auxiliary", "辅助栏需要隐藏、弹出窗口、会话和审核入口");
      }
    }
    const branches = new Set<string>();
    const fallback = new Set<WorkspaceEvent>();
    const viewForEvent: Record<WorkspaceEvent, string> = { "agent.select": "agents", "session.opened": "tasks",
      "task.activate": "tasks", "window.drop": "dock", "dock.release": "dock" };
    for (const [index, binding] of (layout.interactions ?? []).entries()) {
      const path = ["layout", "interactions", index];
      const allowed = workspaceRules[binding.event];
      const branch = JSON.stringify([binding.event, binding.when?.fact, binding.when?.is]);
      if (branches.has(branch) || fallback.has(binding.event)) issue(path, "有重复或无法到达的规则");
      branches.add(branch);
      if (!binding.when) fallback.add(binding.event);
      if (!nodes.has(viewForEvent[binding.event]) ||
        binding.event === "session.opened" && (
          binding.then.includes("view.dock") && !nodes.has("dock") ||
          binding.then.includes("directory.hide") && !agentList) ||
        binding.when && !(allowed.facts as readonly string[]).includes(binding.when.fact) ||
        binding.then.some(action => !(allowed.actions as readonly string[]).includes(action)) ||
        new Set(binding.then).size !== binding.then.length) issue(path, "此事件不支持指定部件、条件或动作");
      if (binding.then.includes("dock.hide") && binding.then.includes("dock.keep") ||
        binding.then.includes("view.focus") && binding.then.includes("view.minimize") ||
        binding.then.includes("directory.show") && binding.then.includes("directory.hide")) issue(path, "规则动作相互冲突");
    }
    if (layout.windows && (!fallback.has("task.activate") || (agentList && !fallback.has("agent.select")) ||
      nodes.has("dock") && (!fallback.has("window.drop") || !fallback.has("dock.release")))) {
      issue(["layout", "interactions"], "已声明的交互入口需要一条无条件规则作为最后分支");
    }
    if (layout.windows && !workspaceInteractionActions(layout.interactions, "task.activate", { front: false }).includes("view.focus"))
      issue(["layout", "interactions"], "任务栏必须能打开或恢复窗口");
    if (agentList && !workspaceInteractionActions(layout.interactions, "agent.select", { expanded: false })
      .some(action => action === "directory.show" || action === "conversation.open"))
      issue(["layout", "interactions"], "Agent 和 Bot 入口必须能打开目录或对话");
    if (nodes.has("dock") && [false, true].some(manual => !workspaceInteractionActions(layout.interactions, "dock.release",
      { "manually-opened": manual }).includes("view.undock"))) issue(["layout", "interactions"], "停靠视图必须可以弹出");
    function checkViews(items: WorkspaceRegionItem[], path: (string | number)[], source: string | null) {
      items.forEach((item, index) => {
        const at = [...path, index];
        if ("container" in item) return checkViews(item.children, [...at, "children"], source);
        if (item.block === "sessions" && item.display === "custom" &&
          !workspaceViewOffers(panels?.recent, { source: "sessions", action: "open" }))
          uiIssue("recent", "自定义会话列表需要能打开会话");
        if ("onSelect" in item && item.onSelect?.menu && item.display !== "menu") {
          issue([...at, "onSelect", "menu"], "仅菜单可以指定选中后是否收起");
        }
        if (!composition && "onSelect" in item && item.onSelect && "stay" in item.onSelect) {
          issue([...at, "onSelect", "stay"], "仅网格布局可以保留当前页面");
        }
        if (!composition && item.block === "back") issue([...at, "block"], "仅网格布局可以使用返回入口");
        const pageId = item.block === "link" ? item.page : "onSelect" in item && item.onSelect && "page" in item.onSelect ? item.onSelect.page : undefined;
        if (!pageId) {
          const surface = blockSurfaces[item.block];
          if (composition && surface && !("onSelect" in item && item.onSelect && "stay" in item.onSelect)) {
            surfaceRoutes.push({ source, surface });
          }
          return;
        }
        const targetPath = item.block === "link" ? [...at, "page"] : [...at, "onSelect", "page"];
        const target = pages.get(pageId);
        if (!target) issue(targetPath, "必须指向当前屏幕已声明的页面");
        else route(source, pageId);
        if (target && item.block !== "link") {
          const surface = item.block === "apps" ? "applications" : item.block === "projects" ? "directory" : "conversation";
          if (!target.cells.some(cell => "surface" in cell && cell.surface === surface)) issue(targetPath, `目标页面缺少 ${surface} 视图`);
        }
      });
    }
    for (const edge of ["top", "bottom"] as const) {
      const items = variant.regions?.[edge];
      if (items) checkViews(items, ["regions", edge], null);
    }
    layout.directory?.forEach((section, index) => {
      if ("content" in section) checkViews(section.content, ["layout", "directory", index, "content"], null);
    });
    function checkCells(area: Pick<WorkspaceGridPage, "rows" | "columns" | "cells">, path: (string | number)[], page: string | null) {
      const occupied = new Set<string>();
      const seen = new Set<WorkspaceSurface>();
      area.cells.forEach((cell, cellIndex) => {
        const at = [...path, "cells", cellIndex];
        const bottom = cell.row + (cell.rows ?? 1) - 1;
        const end = cell.column + (cell.columns ?? 1) - 1;
        if (bottom > area.rows.length || end > area.columns.length) issue(at, "格子超出布局网格");
        let overlap = false;
        for (let row = cell.row; row <= bottom; row++) for (let column = cell.column; column <= end; column++) {
          const coordinate = `${row}:${column}`;
          if (occupied.has(coordinate)) overlap = true;
          occupied.add(coordinate);
        }
        if (overlap) issue(at, "同一布局的格子不能重叠");
        if ("content" in cell) return checkViews(cell.content, [...at, "content"], page);
        if (seen.has(cell.surface)) issue([...at, "surface"], "同一页面不能重复摆放宿主视图");
        seen.add(cell.surface);
        if (page !== null && !firstPlacement.has(cell.surface)) firstPlacement.set(cell.surface, page);
        if (cell.surface === "directory") cell.sections?.forEach((section, index) => {
          if ("content" in section) checkViews(section.content, [...at, "sections", index, "content"], page);
        });
      });
    }
    if (layout.canvas) checkCells(layout.canvas, ["layout", "canvas"], null);
    if (!composition) continue;
    if (!uniqueIds(composition.pages)) issue(["layout", "grid", "pages"], "页面 ID 不能重复");
    if (!pages.has(composition.initial)) issue(["layout", "grid", "initial"], "首页必须是已声明的页面");
    composition.pages.forEach((page, index) => checkCells(page, ["layout", "grid", "pages", index], page.id));
    for (const surface of workspaceSurfaces) {
      if (!firstPlacement.has(surface)) issue(["layout", "grid", "pages"], `缺少宿主视图 ${surface}`);
    }
    for (const { source, surface } of surfaceRoutes) {
      const target = firstPlacement.get(surface);
      if (!target) continue;
      for (const page of source === null ? pages.values() : [pages.get(source)]) {
        if (page && !page.cells.some(cell => "surface" in cell && cell.surface === surface)) route(page.id, target);
      }
    }
    const reachable = new Set([composition.initial, ...routes.get(null) ?? []]);
    for (const id of reachable) for (const target of routes.get(id) ?? []) reachable.add(target);
    composition.pages.forEach((page, index) => {
      if (!reachable.has(page.id)) issue(["layout", "grid", "pages", index, "id"], "页面没有可用入口");
    });
  }
});

export type WorkspaceTheme = z.infer<typeof workspaceThemeSchema>;

export function workspaceThemeName(theme: WorkspaceTheme, language?: string): string {
  return workspaceThemeTranslator(theme.localization, language)(theme.name);
}

export function workspaceThemeAllowsPreferences(theme: WorkspaceTheme, preferences: WorkspaceThemePreferences): boolean {
  return (preferences.palette === undefined || !!theme.palettes?.some(item => item.id === preferences.palette)) &&
    (preferences.wallpaper === undefined || !!theme.customization?.wallpapers &&
      (preferences.wallpaper === null || theme.customization.wallpapers.some(item => item.id === preferences.wallpaper))) &&
    (preferences.backgroundColor === undefined || theme.customization?.backgroundColor === true) &&
    screen.options.every(side => Object.entries(preferences.layout?.[side] ?? {}).every(([key, selected]) =>
      theme[side]?.layoutOptions?.find(option => option.id === key)?.choices.some(choice => choice.id === selected)));
}

export function workspaceThemeAssetPaths(theme: WorkspaceTheme): string[] {
  return [...new Set([theme.wide?.wallpaper, theme.narrow?.wallpaper, theme.wide?.stylesheet, theme.narrow?.stylesheet,
    theme.previews?.wide, theme.previews?.narrow, ...theme.customization?.wallpapers?.map(item => item.asset) ?? []]
    .filter(path => path !== undefined))].sort();
}

export function workspaceThemeJsonSchema() {
  return z.toJSONSchema(workspaceThemeSchema, { io: "input", reused: "ref", override: ({ zodSchema, jsonSchema }) => {
    if (zodSchema === shortcuts) jsonSchema.uniqueItems = true;
    if (zodSchema === workspaceThemeSchema) jsonSchema.anyOf = [{ required: ["wide"] }, { required: ["narrow"] }];
  } });
}

type Issue = z.core.$ZodIssue;

// The union for a region tries a block and a group. Report the closest
// branch, keeping nested paths relative to the root manifest.
function manifestIssues(issues: readonly Issue[], parent: readonly PropertyKey[] = []): Issue[] {
  return issues.flatMap(issue => {
    const path = [...parent, ...issue.path];
    if (issue.code === "invalid_union" && issue.errors.length) {
      const branches = issue.errors.map(branch => manifestIssues(branch, path));
      return branches.reduce((best, branch) => {
        const depth = (entries: Issue[]) => Math.max(...entries.map(entry => entry.path.length + Number(entry.code === "unrecognized_keys")));
        if (depth(branch) !== depth(best)) return depth(branch) > depth(best) ? branch : best;
        return branch.length < best.length ? branch : best;
      });
    }
    return [{ ...issue, path }];
  });
}

function manifestIssueText(issue: Issue): string {
  const path = "theme.json" + issue.path.map(key => typeof key === "number" ? `[${key}]` : `.${String(key)}`).join("");
  switch (issue.code) {
    case "unrecognized_keys": {
      const keys = issue.keys.slice(0, 3).map(key => /^[a-z][a-z0-9_-]{0,47}$/i.test(key) ? key : "（无效字段名）");
      return `${path}：不支持的字段 ${keys.join("、")}`;
    }
    case "invalid_value": return `${path}：应为 ${issue.values.map(String).join("、")}`;
    case "invalid_type": return `${path}：缺少必填值或类型错误（${issue.expected}）`;
    case "too_small": return `${path}：至少为 ${issue.minimum}`;
    case "too_big": return `${path}：最多为 ${issue.maximum}`;
    case "invalid_format": return `${path}：格式不符合规范`;
    case "custom": return `${path}：${issue.message}`;
    default: return `${path}：不符合主题包规范`;
  }
}

export function validateWorkspaceTheme(json: unknown): WorkspaceTheme {
  if (json && typeof json === "object") {
    const raw = json as { wide?: { ui?: unknown }; narrow?: { ui?: unknown } };
    checkWorkspaceViewBudget(raw.wide?.ui);
    checkWorkspaceViewBudget(raw.narrow?.ui);
  }
  const parsed = workspaceThemeSchema.safeParse(json);
  if (!parsed.success) throw new WorkspaceThemeValidationError(manifestIssues(parsed.error.issues).slice(0, 3).map(manifestIssueText).join("；"));
  return parsed.data;
}

export function readWorkspaceThemeJson(content: string): unknown {
  try { return JSON.parse(content); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new WorkspaceThemeValidationError("theme.json 不是有效的 JSON");
  }
}

export function parseWorkspaceTheme(content: string): WorkspaceTheme {
  if (new TextEncoder().encode(content).byteLength > workspaceThemeFileLimit) throw new WorkspaceThemeValidationError("theme.json 超过 48 KiB");
  return validateWorkspaceTheme(readWorkspaceThemeJson(content));
}
