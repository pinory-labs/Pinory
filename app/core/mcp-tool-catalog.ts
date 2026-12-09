import { basename } from "node:path";
import { createToolSearchExtension, type ExtensionAPI, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { modelVisibleMcpTool } from "../shared/mcp-policy.ts";
import { describeMcpTool, type McpToolSource } from "./mcp-tool-definition.ts";
import { preferJsonSchemaConstrainedSampling } from "./pi-extensions/constrained-sampling.ts";
import type { UiMcpToolConfig as McpToolPlan } from "./types.ts";

type JsonValue = McpToolPlan["inputSchema"];
type JsonObject = Record<string, unknown>;
export type McpToolExecutor = Parameters<ExtensionAPI["registerTool"]>[0]["execute"];

type McpToolCatalogEntry = {
  name: string;
  localName: string;
  description: string;
  pluginId: string;
  pluginName: string;
  serverId: string;
  serverName: string;
  deferred: boolean;
};
type McpServiceDirectoryEntry = { id: string; name: string };

const deferredToolSearchName = "pinory_search_tools";
const defaultDeferredToolSearchLimit = 3;
const maxDeferredToolSearchLimit = 6;
export type McpCatalogProvision = {
  plan: McpToolSource;
  tools?: readonly McpToolPlan[];
  execute(tool: McpToolPlan): McpToolExecutor;
  discover?(signal?: AbortSignal): Promise<readonly McpToolPlan[]>;
};

/** One model-facing catalog for any workspace. Only the selected provider can open a connection. */
export class McpToolCatalog {
  private readonly tools = new Map<string, McpToolCatalogEntry>();
  private readonly sources = new Map<string, McpToolSource>();
  private readonly pending = new Map<string, McpCatalogProvision>();
  private readonly discovery = new Map<string, Promise<void>>();
  private readonly registered = new Set<string>();

  private readonly pi: ExtensionAPI;

  constructor(pi: ExtensionAPI, diagnosticText = () => "") {
    this.pi = pi;
    pi.on("before_agent_start", event => {
      if (event.messageType === "user") activateReferencedDeferredTools(pi, this.entries(), event.prompt);
      const diagnostic = diagnosticText();
      const sections = event.systemPromptOptions?.sections;
      if (!sections || !(this.tools.size || this.pending.size || diagnostic)) return;
      const discovery = this.registered.has(deferredToolSearchName)
        ? "未提供的能力先用 pinory_search_tools 按本地工具名或能力搜索，再使用返回的准确全名调用。"
        : "请使用本轮工具列表中的准确名称。";
      sections.pinory_mcp = `扩展工具以本轮工具列表为准。历史会话和 Skill 中的名称不能代替当前注册名；${discovery}Tool not found 表示该名称不可调用，不表示浏览器或 MCP 服务断开；不要反复调用同一失效名称。${diagnostic}`;
    });
    pi.on("context", event => {
      for (let index = event.messages.length - 1; index >= 0; index -= 1) {
        const message = event.messages[index]!;
        if (message.role === "user" || message.role === "toolResult" && !message.isError) break;
        if (message.role !== "toolResult" || !message.isError || !message.toolName.startsWith("mcp__")) continue;
        if (toolResultText(message.content).trim() !== `Tool ${message.toolName} not found`) continue;
        const matches = searchDeferredTools(this.entries(), message.toolName);
        const discovery = this.registered.has(deferredToolSearchName)
          ? "先用 pinory_search_tools 搜索并激活所需工具，按返回的准确名称调用。"
          : "请按本轮工具列表中的准确名称调用。";
        const guidance = `${matches.length ? `当前候选工具：${matches.join(", ")}。` : ""}${discovery}不要重试这个未注册名称。`;
        const messages = [...event.messages];
        messages[index] = { ...message, content: [...message.content, { type: "text", text: guidance }] };
        return { messages };
      }
    });
    pi.on("tool_result", event => {
      if (event.toolName === "read" && isSkillPath(event.input.path ?? event.input.file_path))
        activateReferencedDeferredTools(pi, this.entries(), toolResultText(event.content));
    });
  }

  reset() {
    this.tools.clear();
    this.sources.clear();
    this.pending.clear();
    this.discovery.clear();
    this.registered.clear();
  }

  add(provision: McpCatalogProvision) {
    this.sources.set(mcpCatalogServerId(provision.plan), provision.plan);
    if (provision.tools !== undefined) this.register(provision, provision.tools);
    else if (provision.discover) this.pending.set(mcpCatalogServerId(provision.plan), provision);
  }

  activate() {
    const deferred = this.entries().filter(tool => tool.deferred);
    if (!deferred.length && !this.pending.size) return;
    registerDeferredToolSearch(this.pi, this.registered, () => this.entries(), deferred,
      [...this.pending].map(([id, { plan }]) => ({ id, name: `${plan.pluginName} / ${plan.serverName}` })), this.discover);
    const names = new Set(deferred.map(tool => tool.name));
    const initial = this.pi.getActiveTools().filter(name => !names.has(name));
    this.pi.setActiveTools([...new Set([...initial, deferredToolSearchName])]);
  }

  private entries() { return [...this.tools.values()]; }

  private register({ plan, execute }: McpCatalogProvision, tools: readonly McpToolPlan[]) {
    for (const tool of tools) {
      if (!modelVisibleMcpTool(tool)) continue;
      const definition = describeMcpTool(plan, tool);
      if (this.tools.has(definition.name)) continue;
      this.pi.registerTool({ ...definition, prepareArguments: args => prepareMcpArguments(args, tool.inputSchema), execute: execute(tool) });
      this.tools.set(definition.name, { name: definition.name, localName: tool.name, description: tool.description ?? tool.title ?? tool.name,
        serverId: mcpCatalogServerId(plan), pluginId: plan.pluginId, pluginName: plan.pluginName, serverName: plan.serverName, deferred: definition.exposure === "deferred" });
    }
  }

  private readonly discover = async (query: string, requested: string | undefined, signal?: AbortSignal) => {
    const normalizedQuery = query.toLowerCase();
    const id = requested ? this.resolveService(requested) : [...this.sources]
      .find(([id, plan]) => normalizedQuery === id.toLowerCase() || normalizedQuery.startsWith(plan.toolPrefix.toLowerCase()))?.[0];
    if (!id) return;
    const provision = this.pending.get(id);
    if (!provision) return id;
    let loading = this.discovery.get(id);
    if (!loading) {
      const pending = provision.discover!(signal).then(tools => {
        if (this.pending.get(id) !== provision) return;
        this.register(provision, tools);
        this.pending.delete(id);
      });
      loading = pending.finally(() => { if (this.discovery.get(id) === loading) this.discovery.delete(id); });
      this.discovery.set(id, loading);
    }
    await loading;
    return id;
  };

  private resolveService(requested: string) {
    const normalized = requested.toLowerCase();
    if (this.sources.has(requested)) return requested;
    const exact = [...this.sources].find(([id]) => id.toLowerCase() === normalized);
    if (exact) return exact[0];
    const matches = [...this.sources].filter(([, plan]) =>
      [plan.pluginId, plan.pluginName, plan.serverName, `${plan.pluginName} / ${plan.serverName}`]
        .some(name => name.toLowerCase() === normalized));
    if (matches.length > 1) throw new Error(`有多个扩展服务与该名称相符，请使用准确标识：${matches.map(([id]) => id).join("、")}`);
    if (!matches.length) throw new Error("未找到指定的扩展服务");
    return matches[0]![0];
  }
}

function mcpCatalogServerId(plan: McpToolSource) {
  return plan.toolPrefix.slice(0, -2);
}

function registerDeferredToolSearch(
  pi: ExtensionAPI,
  registeredTools: Set<string>,
  catalog: () => McpToolCatalogEntry[],
  deferred: McpToolCatalogEntry[],
  undiscovered: McpServiceDirectoryEntry[],
  discover?: (query: string, server: string | undefined, signal?: AbortSignal) => Promise<string | undefined>,
): void {
  const directory = buildDeferredPluginDirectory(deferred);
  const discoveryHint = undiscovered.length ? `尚无工具清单的服务：${undiscovered.map(({ name, id }) => `${name} (${id})`).join("、")}。请在 server 填服务标识，再用 query 指定能力；query 可以填服务标识以列出该服务的候选工具。` : "";

  if (!registeredTools.has(deferredToolSearchName)) {
    registeredTools.add(deferredToolSearchName);
    const nativeSearch = createToolSearchExtension();
    // Search the live session registry, including native and already-active tools.
    // The MCP catalog adds local names and package metadata, not an allowlist.
    nativeSearch(new Proxy(pi, { get(target, key) {
      if (key === "getAllTools") return () => target.getAllTools().filter(tool => tool.exposure !== "hidden" && tool.name !== deferredToolSearchName);
      if (key !== "registerTool") return Reflect.get(target, key);
      return (nativeTool: ToolDefinition) => target.registerTool({
        name: deferredToolSearchName,
        exposure: nativeTool.exposure,
        reachesTools: () => "all",
        defaultActive: true,
        label: "搜索工具",
        description: `搜索当前会话的工具，包括原生插件、App、MCP 和已经启用的工具；未启用的匹配工具会被激活。指令或 Skill 提到准确工具名时，按该名称搜索；能力未知时按任务搜索。MCP 插件：${directory}。${discoveryHint}`,
        parameters: Type.Object({
          query: Type.String({ description: "需要查找的能力或任务" }),
          ...(undiscovered.length ? { server: Type.Optional(Type.String({ description: "要加载的准确扩展服务标识" })) } : {}),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxDeferredToolSearchLimit }))
        }),
        constrainedSampling: preferJsonSchemaConstrainedSampling,
        async execute(_toolCallId, params, signal, onUpdate, ctx) {
          const limit = Math.min(maxDeferredToolSearchLimit, Math.max(1, params.limit ?? defaultDeferredToolSearchLimit));
          const query = params.query.trim().toLowerCase();
          const localQuery = query.includes("__") ? query.split("__").at(-1)! : query;
          const requested = "server" in params && typeof params.server === "string" ? params.server.trim() : undefined;
          const discovered = await discover?.(params.query.trim(), requested, signal);
          const known = new Map(catalog().map(tool => [tool.name, tool]));
          const liveCatalog = target.getAllTools()
            .filter(tool => tool.exposure !== "hidden" && tool.name !== deferredToolSearchName)
            .map(tool => known.get(tool.name) ?? {
              name: tool.name, localName: tool.name, description: tool.description ?? "",
              serverId: "", pluginId: tool.sourceInfo?.path ?? "", pluginName: "", serverName: "", deferred: false
            });
          const candidates = discovered ? liveCatalog.filter(tool => tool.serverId === discovered) : liveCatalog;
          const matches = discovered?.toLowerCase() === query
            ? candidates.slice(0, limit).map(tool => tool.name) : searchDeferredTools(candidates, params.query, limit);
          const exact = liveCatalog.some(tool => tool.name.toLowerCase() === query || tool.localName.toLowerCase() === localQuery);
          const hasNativeMatch = matches.some(name => !known.has(name));
          if (!discovered && !exact && !hasNativeMatch && !/[\p{Script=Han}]/u.test(query)) {
            const result = await nativeTool.execute(_toolCallId, { query: params.query, limit }, signal, onUpdate, ctx);
            if ((result.details as { loaded?: string[] } | undefined)?.loaded?.length) return result;
          }
          if (matches.length === 0) {
            return {
              content: [{ type: "text", text: `当前会话工具列表中未找到与“${params.query}”匹配的工具。搜索未命中不能判断插件是否启用、保险库是否解锁或服务是否运行。` }],
              details: { matches: [], added: [] }
            };
          }
          const active = pi.getActiveTools();
          const added = matches.filter((name) => !active.includes(name));
          pi.setActiveTools([...new Set([...active, ...added])]);
          const summaries = matches.map((name) => formatDeferredToolMatch(requireCatalogToolByName(liveCatalog, name)));
          return {
            content: [{ type: "text", text: summaries.join("\n") }],
            details: { matches, added }
          };
        }
      });
    } }));
  }
}

export function searchDeferredTools(
  catalog: Array<{
    name: string;
    description: string;
    localName?: string;
    pluginId?: string;
    pluginName?: string;
    serverName?: string;
  }>,
  query: string,
  limit = defaultDeferredToolSearchLimit
): string[] {
  const normalizedQuery = query.trim().toLowerCase();
  const terms = tokenizeToolSearch(normalizedQuery);
  if (!normalizedQuery || terms.length === 0) return [];
  return catalog
    .map((tool) => {
      const name = tool.name.toLowerCase();
      const localName = (tool.localName ?? tool.name).toLowerCase();
      const description = tool.description.toLowerCase();
      const plugin = `${tool.pluginName ?? ""} ${tool.pluginId ?? ""} ${tool.serverName ?? ""}`.toLowerCase();
      let score = name === normalizedQuery || localName === normalizedQuery
        ? 20
        : name.includes(normalizedQuery) || localName.includes(normalizedQuery)
          ? 10
          : 0;
      for (const term of terms) {
        if (name === term || localName === term) score += 8;
        else if (name.includes(term) || localName.includes(term)) score += 4;
        if (description.includes(term)) score += 1;
        if (plugin.includes(term)) score += 2;
      }
      return { name: tool.name, score };
    })
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score || left.name.localeCompare(right.name))
    .slice(0, Math.min(maxDeferredToolSearchLimit, Math.max(1, Math.trunc(limit))))
    .map((item) => item.name);
}

function tokenizeToolSearch(value: string): string[] {
  const tokens = value.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const expanded = [...tokens, ...tokens.flatMap(token => token.includes("__") ? token.split("__").filter(Boolean) : [])];
  for (const token of tokens) {
    const sequences = token.match(/[\p{Script=Han}]+/gu) ?? [];
    for (const sequence of sequences) {
      const chars = [...sequence];
      for (let index = 0; index < chars.length - 1; index += 1) {
        expanded.push(`${chars[index]}${chars[index + 1]}`);
      }
    }
  }
  return [...new Set(expanded)];
}

export function resolveExactDeferredToolReferences(
  catalog: Array<{ name: string; localName: string }>,
  text: string
): string[] {
  if (!text.trim()) return [];
  const matches: Array<{ name: string; index: number }> = [];
  for (const tool of catalog) {
    const aliases = [...new Set([tool.localName, tool.name])];
    let firstIndex = -1;
    for (const alias of aliases) {
      const escaped = escapeRegExp(alias);
      const patterns = [
        new RegExp(`(?:^|[^\\p{L}\\p{N}_])${escaped}\\s*\\(`, "u"),
        new RegExp(`\"tool\"\\s*:\\s*\"${escaped}\"`)
      ];
      for (const pattern of patterns) {
        const index = text.search(pattern);
        if (index >= 0 && (firstIndex < 0 || index < firstIndex)) firstIndex = index;
      }
    }
    if (firstIndex >= 0) matches.push({ name: tool.name, index: firstIndex });
  }
  return matches
    .sort((left, right) => left.index - right.index || left.name.localeCompare(right.name))
    .map((match) => match.name);
}

function activateReferencedDeferredTools(
  pi: ExtensionAPI,
  catalog: McpToolCatalogEntry[],
  text: string
): string[] {
  const deferredCatalog = catalog.filter((tool) => tool.deferred);
  if (deferredCatalog.length === 0 || !text.trim()) return [];
  const referenced = resolveExactDeferredToolReferences(deferredCatalog, text);
  if (referenced.length === 0) return [];
  const active = pi.getActiveTools();
  const added = referenced.filter((name) => !active.includes(name));
  if (added.length > 0) pi.setActiveTools([...new Set([...active, ...added])]);
  return added;
}

function isSkillPath(value: unknown): boolean {
  return typeof value === "string" && basename(value).toLowerCase() === "skill.md";
}

function toolResultText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .map((block) => isObject(block) && block.type === "text" && typeof block.text === "string" ? block.text : "")
    .filter(Boolean)
    .join("\n");
}

function buildDeferredPluginDirectory(catalog: McpToolCatalogEntry[]): string {
  const plugins = new Map<string, { name: string; count: number }>();
  for (const tool of catalog) {
    const current = plugins.get(tool.pluginId);
    if (current) current.count += 1;
    else plugins.set(tool.pluginId, { name: compactDirectoryLabel(tool.pluginName || tool.pluginId), count: 1 });
  }
  return [...plugins.values()]
    .sort((left, right) => left.name.localeCompare(right.name))
    .map((plugin) => `${plugin.name}(${plugin.count})`)
    .join("；");
}

function compactDirectoryLabel(value: string): string {
  const normalized = value.replace(/\s+/g, " ").trim();
  return normalized.length <= 64 ? normalized : `${normalized.slice(0, 61)}...`;
}

function formatDeferredToolMatch(tool: McpToolCatalogEntry): string {
  return `${tool.localName} [${tool.name}] - ${tool.description}`;
}

function requireCatalogToolByName(catalog: McpToolCatalogEntry[], name: string): McpToolCatalogEntry {
  const tool = catalog.find((entry) => entry.name === name);
  if (!tool) throw new Error(`Deferred tool catalog entry disappeared: ${name}`);
  return tool;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function prepareMcpArguments(args: unknown, schema: JsonValue): JsonObject {
  if (isObject(args)) return args;
  const propertyName = singleObjectSchemaProperty(schema);
  if (!propertyName) return {};
  return {
    [propertyName]: coerceMcpValue(args, objectSchemaProperty(schema, propertyName))
  };
}

function singleObjectSchemaProperty(schema: JsonValue): string | undefined {
  if (!isObject(schema) || !schemaHasType(schema, "object") || !isObject(schema.properties)) return undefined;
  const propertyNames = Object.keys(schema.properties);
  if (propertyNames.length === 0) return undefined;
  if (Array.isArray(schema.required)) {
    const requiredNames = schema.required.filter((item): item is string => typeof item === "string");
    if (requiredNames.length === 1 && propertyNames.includes(requiredNames[0])) return requiredNames[0];
  }
  return propertyNames.length === 1 ? propertyNames[0] : undefined;
}

function objectSchemaProperty(schema: JsonValue, propertyName: string): JsonValue | undefined {
  if (!isObject(schema) || !isObject(schema.properties)) return undefined;
  const value = schema.properties[propertyName];
  return isJsonValue(value) ? value : undefined;
}

function coerceMcpValue(value: unknown, schema: JsonValue | undefined): JsonValue {
  if (schema && isObject(schema)) {
    if (schemaHasType(schema, "string") && (typeof value === "number" || typeof value === "boolean")) return String(value);
    if (schemaHasType(schema, "number") || schemaHasType(schema, "integer")) {
      if (typeof value === "string" && value.trim() !== "") {
        const parsed = Number(value);
        if (Number.isFinite(parsed)) return parsed;
      }
    }
    if (schemaHasType(schema, "boolean") && typeof value === "string") {
      const normalized = value.trim().toLowerCase();
      if (normalized === "true") return true;
      if (normalized === "false") return false;
    }
  }
  return toJsonValue(value) ?? null;
}

function schemaHasType(schema: JsonObject, typeName: string): boolean {
  return schema.type === typeName || (Array.isArray(schema.type) && schema.type.includes(typeName));
}

function isJsonValue(value: unknown): value is JsonValue {
  return toJsonValue(value) !== undefined;
}

export function toJsonValue(value: unknown): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (value === null || typeof value === "boolean" || typeof value === "number" || typeof value === "string") return value;
  if (Array.isArray(value)) {
    const items = value
      .map((item) => toJsonValue(item))
      .filter((item): item is JsonValue => item !== undefined);
    return items;
  }
  if (!isObject(value)) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const [key, item] of Object.entries(value)) {
    const jsonValue = toJsonValue(item);
    if (jsonValue !== undefined) result[key] = jsonValue;
  }
  return result;
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
