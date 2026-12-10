import { basename } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { searchCatalog, type DiscoveryTool } from "@earendil-works/pi-codemode/discovery";
import { isMcpInputSchemaDeclarable } from "@earendil-works/pi-mcp";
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
        ? `If a tool is missing, use ${deferredToolSearchName} to search by local tool name or capability, then call the exact full name returned.`
        : "Call tools by the exact names listed for this turn.";
      sections.pinory_mcp = `Use the extension tool list for this turn. Names in earlier messages or Skills do not override registered names. ${discovery} "Tool not found" means the name is not callable, not that the browser or MCP service is disconnected. Do not retry the same unavailable name.${diagnostic}`;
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
    registerDeferredToolSearch(this.pi, this.registered, () => this.entries(),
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
  undiscovered: McpServiceDirectoryEntry[],
  discover?: (query: string, server: string | undefined, signal?: AbortSignal) => Promise<string | undefined>,
): void {
  const discoveryHint = undiscovered.length ? `尚无工具清单的服务：${undiscovered.map(({ name, id }) => `${name} (${id})`).join("、")}。请在 server 填服务标识，再用 query 指定能力；query 可以填服务标识以列出该服务的候选工具。` : "";

  if (!registeredTools.has(deferredToolSearchName)) {
    registeredTools.add(deferredToolSearchName);
    pi.registerTool({
        name: deferredToolSearchName,
        exposure: "model-only",
        reachesTools: () => "all",
        defaultActive: true,
        label: "搜索工具",
        description: `搜索当前会话的工具，包括原生插件、App、MCP 和已经启用的工具；未启用的匹配工具会被激活。指令或 Skill 提到准确工具名时，按该名称搜索；能力未知时按任务搜索。${discoveryHint}`,
        parameters: Type.Object({
          query: Type.String({ description: "需要查找的能力或任务" }),
          ...(undiscovered.length ? { server: Type.Optional(Type.String({ description: "要加载的准确扩展服务标识" })) } : {}),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: maxDeferredToolSearchLimit }))
        }),
        constrainedSampling: preferJsonSchemaConstrainedSampling,
        async execute(_toolCallId, params, signal) {
          const limit = Math.min(maxDeferredToolSearchLimit, Math.max(1, params.limit ?? defaultDeferredToolSearchLimit));
          const query = params.query.trim().toLowerCase();
          const requested = "server" in params && typeof params.server === "string" ? params.server.trim() : undefined;
          const discovered = await discover?.(params.query.trim(), requested, signal);
          const known = new Map(catalog().map(tool => [tool.name, tool]));
          const liveCatalog = pi.getAllTools()
            .filter(tool => tool.exposure !== "hidden" && tool.name !== deferredToolSearchName && isMcpInputSchemaDeclarable(tool.parameters))
            .map(tool => ({ ...(known.get(tool.name) ?? {
              name: tool.name, localName: tool.name, description: tool.description ?? "",
              serverId: "", pluginId: tool.sourceInfo?.path ?? "", pluginName: "", serverName: "", deferred: false
            }), inputSchema: tool.parameters as Record<string, unknown> }));
          const candidates = discovered ? liveCatalog.filter(tool => tool.serverId === discovered) : liveCatalog;
          const matches = discovered?.toLowerCase() === query
            ? candidates.slice(0, limit).map(tool => tool.name) : searchDeferredTools(candidates, params.query, limit);
          if (matches.length === 0) {
            return {
              content: [{ type: "text", text: `当前会话工具列表中未找到与“${params.query}”匹配的工具。搜索未命中不能判断插件是否启用、保险库是否解锁或服务是否运行。` }],
              details: { matches: [], added: [] }
            };
          }
          const active = pi.getActiveTools();
          const added = matches.filter((name) => !active.includes(name));
          if (added.length) pi.setActiveTools([...active, ...added]);
          const summaries = matches.map((name) => formatDeferredToolMatch(requireCatalogToolByName(liveCatalog, name)));
          return {
            content: [{ type: "text", text: summaries.join("\n") }],
            details: { matches, added }
          };
        }
      });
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
    serverId?: string;
    inputSchema?: DiscoveryTool["inputSchema"];
  }>,
  query: string,
  limit = defaultDeferredToolSearchLimit
): string[] {
  const cap = Math.min(maxDeferredToolSearchLimit, Math.max(1, Math.trunc(limit)));
  const key = query.trim().toLowerCase();
  if (!key) return [];
  const local = key.startsWith("mcp__") ? key.split("__").at(-1) : undefined;
  const exact = catalog.filter(tool => tool.name.toLowerCase() === key);
  if (exact.length) return exact.slice(0, cap).map(tool => tool.name);
  const byAlias = catalog.filter(tool => tool.localName?.toLowerCase() === (local || key));
  if (byAlias.length) return byAlias.slice(0, cap).map(tool => tool.name);
  // A tool identifier is a reference, not prose. A shared suffix such as
  // "_lookup" must not activate an unrelated tool in its place.
  if (/^[a-z0-9]+(?:_[a-z0-9_]+)+$/i.test(key))
    catalog = catalog.filter(tool => tool.name.toLowerCase().includes(key) || tool.localName?.toLowerCase().includes(key));
  const namespaces = new Map<string, { name: string; description: string }>();
  const tools = catalog.map(tool => {
    const namespace = tool.serverId || tool.pluginId;
    if (namespace && !namespaces.has(namespace)) namespaces.set(namespace, { name: namespace,
      description: [tool.pluginId, tool.pluginName, tool.serverName].filter(Boolean).join(" ") });
    return { name: tool.name, description: [tool.localName, tool.description].filter(Boolean).join(" "),
      inputSchema: tool.inputSchema ?? {}, namespace };
  });
  return searchCatalog({ tools, namespaces: [...namespaces.values()] }, query, cap).map(tool => tool.name);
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
  return { [propertyName]: args };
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

function schemaHasType(schema: JsonObject, typeName: string): boolean {
  return schema.type === typeName || (Array.isArray(schema.type) && schema.type.includes(typeName));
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
