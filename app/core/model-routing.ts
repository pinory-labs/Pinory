import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ModelRuntime, VirtualModelDefinition } from "@earendil-works/pi-coding-agent";
import { agentDir } from "./paths.ts";

export type ModelRouteRule = {
  when: "has_image" | "thinking_high" | "long_context" | "has_tools";
  provider: string;
  modelId: string;
  thinkingLevel?: ModelThinkingLevel;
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

function readObject(file: string): Record<string, unknown> {
  if (!existsSync(file)) return {};
  try {
    const value = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch { return {}; }
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function validTarget(value: unknown): { provider: string; modelId: string; thinkingLevel?: ModelThinkingLevel } | undefined {
  const v = object(value);
  if (typeof v.provider !== "string" || typeof v.modelId !== "string" || !v.provider.trim() || !v.modelId.trim()) return undefined;
  return { provider: v.provider.trim(), modelId: v.modelId.trim(), ...(typeof v.thinkingLevel === "string" ? { thinkingLevel: v.thinkingLevel as ModelThinkingLevel } : {}) };
}

export function readModelRoutingConfig(projectDir?: string): ModelRoutingConfig {
  const global = object(readObject(join(agentDir, "settings.json")).pinory);
  const project = projectDir ? object(readObject(join(projectDir, ".pi", "settings.json")).pinory) : {};
  const raw = { ...object(global.modelRouting), ...object(project.modelRouting) };
  const virtualModels: VirtualModelConfig[] = [];
  if (Array.isArray(raw.virtualModels)) for (const item of raw.virtualModels) {
    const v = object(item), target = validTarget(v.default);
    if (typeof v.provider !== "string" || typeof v.id !== "string" || typeof v.name !== "string" || !target) continue;
    const rules: ModelRouteRule[] = [];
    if (Array.isArray(v.rules)) for (const rule of v.rules) {
      const r = object(rule), t = validTarget(r);
      if (t && ["has_image", "thinking_high", "long_context", "has_tools"].includes(String(r.when))) rules.push({ when: r.when as ModelRouteRule["when"], ...t });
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
function hasTools(messages: readonly Message[]): boolean { return messages.some(message => Array.isArray((message as any).content) && (message as any).role === "tool"); }

export function registerConfiguredVirtualModels(runtime: ModelRuntime, projectDir: string): number {
  const config = readModelRoutingConfig(projectDir);
  if (config.enabled !== true) return 0;
  let count = 0;
  for (const definition of config.virtualModels ?? []) {
    const route: VirtualModelDefinition["route"] = async request => {
      let target = definition.default;
      for (const rule of definition.rules ?? []) {
        const matches = rule.when === "has_image" ? hasImage(request.messages) : rule.when === "has_tools" ? hasTools(request.messages) : rule.when === "thinking_high" ? ["high", "xhigh", "max", "ultra"].includes(request.thinkingLevel) : request.messages.length > 12;
        if (matches) { target = rule; break; }
      }
      const classifier = config.classifier;
      if (classifier?.enabled === true && classifier.trueTarget && classifier.falseTarget) {
        const classifierModel = runtime.getModelOfType("classifier", classifier.provider, classifier.modelId);
        if (classifierModel) {
          const lastUser = request.messages.filter(m => m.role === "user").slice(-1)[0];
          const result = await runtime.classify(classifierModel, { state: { text: JSON.stringify(lastUser?.content ?? "") }, questions: { route: { type: "bool", instructions: classifier.question ?? "Choose the route for this request.", criteria: { true: "Use the true target.", false: "Use the false target." } } } });
          target = result.answers.route?.type === "bool" && result.answers.route.probability >= 0.5 ? classifier.trueTarget : classifier.falseTarget;
        }
      }
      const model = runtime.getModel(target.provider, target.modelId);
      if (!model) throw new Error(`Model routing target is unavailable: ${target.provider}/${target.modelId}`);
      return { model, thinkingLevel: target.thinkingLevel ?? request.thinkingLevel };
    };
    runtime.registerVirtualModel({ provider: definition.provider, id: definition.id, name: definition.name, route,
      ...(definition.thinkingLevels ? { thinkingLevels: definition.thinkingLevels } : {}), ...(definition.contextWindow ? { contextWindow: definition.contextWindow } : {}), ...(definition.maxTokens ? { maxTokens: definition.maxTokens } : {}), ...(definition.input ? { input: definition.input } : {}) });
    count++;
  }
  return count;
}
