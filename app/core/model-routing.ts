import { readSettingsRecord } from "./extension-settings.ts";
import { join } from "node:path";
import type { Message, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelRuntime, VirtualModelDefinition } from "@earendil-works/pi-coding-agent";
import { loadPiCodingAgent } from "./runtime-loader.ts";
import { agentDir } from "./paths.ts";
import { activeModelScope, type ModelConfigScope } from './model-config.ts';

export type ModelRouteRule = {
  when: "has_image" | "thinking_high" | "long_context" | "has_tools";
  provider: string;
  modelId: string;
  thinkingLevel?: ModelThinkingLevel;
  minTokens?: number;
};

export type VirtualModelConfig = {
  provider: string;
  id: string;
  name: string;
  default: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel };
  rules?: ModelRouteRule[];
  thinkingLevels?: ModelThinkingLevel[];
  contextWindow?: number;
  maxTokens?: number;
  input?: ("text" | "image")[];
};

export type ClassifierRouteConfig = {
  enabled?: boolean;
  provider: string;
  modelId: string;
  question?: string;
  trueTarget?: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel };
  falseTarget?: { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel };
};

export type ModelRoutingConfig = {
  enabled?: boolean;
  virtualModels?: VirtualModelConfig[];
  classifier?: ClassifierRouteConfig;
};

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validTarget(value: unknown): { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel } | undefined {
  const v = object(value);
  if (typeof v.provider !== "string" || typeof v.modelId !== "string" || !v.provider.trim() || !v.modelId.trim()) return undefined;
  return { provider: v.provider.trim(), modelId: v.modelId.trim(), ...(typeof v.thinkingLevel === "string" ? { thinkingLevel: v.thinkingLevel as ModelThinkingLevel } : {}) };
}

export function readModelRoutingConfig(projectDir?: string, scope: ModelConfigScope = projectDir ? activeModelScope(projectDir) : 'global'): ModelRoutingConfig {
  const dir = projectDir && scope === 'project' ? join(projectDir, '.pi') : agentDir;
  const raw = object(object(readSettingsRecord(join(dir, 'settings.json')).pinory).modelRouting);
  const virtualModels: VirtualModelConfig[] = [];
  if (Array.isArray(raw.virtualModels)) for (const item of raw.virtualModels) {
    const v = object(item), target = validTarget(v.default);
    if (typeof v.provider !== "string" || typeof v.id !== "string" || typeof v.name !== "string" || !target) continue;
    const rules: ModelRouteRule[] = [];
    if (Array.isArray(v.rules)) for (const rule of v.rules) {
      const r = object(rule), t = validTarget(r);
      if (t && ["has_image", "thinking_high", "long_context", "has_tools"].includes(String(r.when))) rules.push({ when: r.when as ModelRouteRule["when"], ...t,
        ...(Number.isSafeInteger(r.minTokens) && Number(r.minTokens) > 0 ? { minTokens: Number(r.minTokens) } : {}) });
    }
    virtualModels.push({ provider: v.provider, id: v.id, name: v.name, default: target, rules,
      ...(Array.isArray(v.thinkingLevels) ? { thinkingLevels: v.thinkingLevels.filter((x): x is ModelThinkingLevel => typeof x === "string") } : {}),
      ...(typeof v.contextWindow === "number" ? { contextWindow: v.contextWindow } : {}),
      ...(typeof v.maxTokens === "number" ? { maxTokens: v.maxTokens } : {}),
      ...(Array.isArray(v.input) ? { input: v.input.filter((x): x is "text" | "image" => x === "text" || x === "image") } : {}) });
  }
  const c = object(raw.classifier);
  const classifier = typeof c.provider === "string" && typeof c.modelId === "string" ? {
    enabled: c.enabled === true, provider: c.provider, modelId: c.modelId,
    ...(typeof c.question === "string" ? { question: c.question } : {}),
    ...(validTarget(c.trueTarget) ? { trueTarget: validTarget(c.trueTarget) } : {}),
    ...(validTarget(c.falseTarget) ? { falseTarget: validTarget(c.falseTarget) } : {})
  } : undefined;
  return { enabled: raw.enabled === true, virtualModels, ...(classifier ? { classifier } : {}) };
}

function hasImage(messages: readonly Message[]): boolean { return messages.some(message => Array.isArray(message.content) && message.content.some((part: any) => part?.type === "image")); }
function hasTools(messages: readonly Message[]): boolean {
  return messages.some(message => message.role === "toolResult" || message.role === "assistant" && message.content.some(part => part.type === "toolCall"));
}

export function registerConfiguredVirtualModels(runtime: ModelRuntime, projectDir: string, scope?: ModelConfigScope): number {
  const config = readModelRoutingConfig(projectDir, scope);
  if (config.enabled !== true) return 0;
  let count = 0;
  for (const definition of config.virtualModels ?? []) {
    const route: VirtualModelDefinition["route"] = async request => {
      request.signal?.throwIfAborted();
      // Stay on the same physical model throughout a tool chain, retry or direct summary.
      const prior = request.failed ?? request.previous;
      const state = object(request.state), saved = validTarget(state.target);
      if (request.reason !== "user") {
        const model = prior?.model ?? (saved ? runtime.getModel(saved.provider, saved.modelId) : undefined);
        if (model && model.api !== "pi-virtual") return { model, thinkingLevel: prior?.thinkingLevel ?? saved?.thinkingLevel ?? request.thinkingLevel, state: request.state };
      }
      let target = definition.default;
      let ruleMatched = false;
      let tokenEstimate: number | undefined;
      for (const rule of definition.rules ?? []) {
        let matches: boolean;
        if (rule.when === "has_image") matches = hasImage(request.messages);
        else if (rule.when === "has_tools") matches = hasTools(request.messages);
        else if (rule.when === "thinking_high") matches = ["high", "xhigh", "max", "ultra"].includes(request.thinkingLevel);
        else {
          if (tokenEstimate === undefined) {
            const { estimateTokens } = await loadPiCodingAgent();
            request.signal?.throwIfAborted();
            tokenEstimate = request.messages.reduce((sum, message) => sum + estimateTokens(message), 0);
          }
          matches = tokenEstimate >= (rule.minTokens ?? 32768);
        }
        if (matches) { target = rule; ruleMatched = true; break; }
      }
      const classifier = config.classifier;
      let classifierUsage = object(state.classifierUsage);
      if (!ruleMatched && request.reason === "user" && classifier?.enabled === true && classifier.trueTarget && classifier.falseTarget) {
        const classifierModel = runtime.getModelOfType("classifier", classifier.provider, classifier.modelId);
        if (classifierModel) {
          const lastUser = request.messages.filter(m => m.role === "user").slice(-1)[0];
          const result = await runtime.classify(classifierModel, { state: { text: JSON.stringify(lastUser?.content ?? "") }, questions: { route: { type: "bool", instructions: classifier.question ?? "Choose the route for this request.", criteria: { true: "Use the true target.", false: "Use the false target." } } } }, { signal: request.signal });
          request.signal?.throwIfAborted();
          if (result.usage) classifierUsage = {
            calls: Number(classifierUsage.calls ?? 0) + 1,
            input: Number(classifierUsage.input ?? 0) + result.usage.input + result.usage.cacheRead + result.usage.cacheWrite,
            output: Number(classifierUsage.output ?? 0) + result.usage.output,
            cost: Number(classifierUsage.cost ?? 0) + result.usage.cost.total
          };
          if (result.stopReason === "stop" && result.answers.route?.type === "bool") target = result.answers.route.probability >= 0.5 ? classifier.trueTarget : classifier.falseTarget;
        }
      }
      const model = runtime.getModel(target.provider, target.modelId);
      if (!model) throw new Error(`Model routing target is unavailable: ${target.provider}/${target.modelId}`);
      return { model, thinkingLevel: target.thinkingLevel ?? request.thinkingLevel,
        state: { target: { provider: model.provider, modelId: model.id, thinkingLevel: target.thinkingLevel ?? request.thinkingLevel }, classifierUsage } };
    };
    runtime.registerVirtualModel({ provider: definition.provider, id: definition.id, name: definition.name, route,
      ...(definition.thinkingLevels ? { thinkingLevels: definition.thinkingLevels } : {}), ...(definition.contextWindow ? { contextWindow: definition.contextWindow } : {}), ...(definition.maxTokens ? { maxTokens: definition.maxTokens } : {}), ...(definition.input ? { input: definition.input } : {}) });
    count++;
  }
  return count;
}
