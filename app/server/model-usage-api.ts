import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { readModelsConfig, saveAccountModelPreferences, type ModelConfigScope } from '../core/model-config.ts';
import { testProviderModel, testSavedModel, type TestProviderModelInput } from '../core/model-connection-probe.ts';
import { findProjectOrDefault } from '../core/project-store.ts';
import { currentRequestIdentity } from '../core/request-identity.ts';
import type { CapabilityMode } from '../shared/chat-model-capabilities.ts';
import { HttpError, readJsonBody, readOptionalBoolean, readOptionalString, readString, sendJson } from './http.ts';

type ModelConfig = ReturnType<typeof readModelsConfig>;
type DraftOverrides = Pick<TestProviderModelInput, 'developerRoleMode' | 'maxTokensField' | 'sessionAffinityFormat'>;
type ModelWriteTarget = { preview: ModelConfig; project: NonNullable<ReturnType<typeof findProjectOrDefault>>; scope: ModelConfigScope; switching: boolean; projectDir: string | undefined; path: string };
type Dependencies = {
  createRuntime(projectDir: string, scope: ModelConfigScope): Promise<ModelRuntime>;
  resolveScope(value: unknown, projectDir: string): ModelConfigScope;
  resolveWriteTarget(body: Record<string, unknown>): ModelWriteTarget;
  finishSelection(target: ModelWriteTarget): Promise<ModelConfig>;
  applyChange(before: ModelConfig, after: ModelConfig, projectDir?: string): Promise<string>;
  readDraftOverrides(body: Record<string, unknown>): DraftOverrides;
};

/** Model usage is separate from creating or editing a supplier's connection. */
export async function handleModelUsageApi(request: IncomingMessage, response: ServerResponse, path: string, deps: Dependencies): Promise<boolean> {
  if (request.method !== 'POST' || !['/api/models-config/preferences', '/api/models-config/test'].includes(path)) return false;
  const body = await readJsonBody(request);
  if (path.endsWith('/preferences')) {
    const target = deps.resolveWriteTarget(body);
    const before = target.preview;
    if (!Array.isArray(body.models)) throw new HttpError(400, '模型偏好格式无效');
    const models = body.models.map(readPreferences);
    saveAccountModelPreferences(readString(body, 'provider'), models, target.path, target.projectDir);
    const selected = await deps.finishSelection(target);
    const updateScope = await deps.applyChange(before, readModelsConfig(target.project.path, target.scope), target.projectDir);
    sendJson(response, 200, { config: selected, updateScope });
  } else {
    const testKind = body.testKind === 'tools' ? 'tools' : 'generation';
    const provider = readOptionalString(body, 'provider') ?? 'pinory-model-test';
    const modelId = readString(body, 'modelId');
    if (body.saved === true) {
      const project = findProjectOrDefault(readOptionalString(body, 'projectId'));
      if (!project) throw new HttpError(404, '项目不存在或无访问权');
      const scope = deps.resolveScope(body.configScope, project.path);
      const runtime = await deps.createRuntime(project.path, scope);
      const { installConfiguredChatAdapters } = await import('../core/chat-provider-adapters.ts');
      const config = await installConfiguredChatAdapters(runtime, project.path, scope);
      const configured = config.providers.find(item => item.name === provider)?.models.find(item => item.id === modelId);
      if (!configured) throw new HttpError(404, '找不到已保存的模型，请刷新并重新选择');
      const model = runtime.getModel(provider, modelId);
      if (!model) throw new HttpError(400, '已保存的模型连接不可用，请检查供应商配置');
      sendJson(response, 200, await testSavedModel(runtime, model, { testKind, strictTools: configured.strictTools }));
    } else {
      const hosted = currentRequestIdentity()?.provider === 'oidc';
      if (provider.startsWith('account_')) throw new HttpError(400, '账号自带模型只能测试已保存的连接');
      const apiKey = readOptionalString(body, 'apiKey') ?? '';
      if (hosted && !apiKey.trim()) throw new HttpError(400, '测试未保存的连接需要填写该连接自己的 API Key。测试已保存的连接可直接使用宿主凭据。');
      sendJson(response, 200, await testProviderModel({
        testKind, provider, modelId, apiKey, literalCredential: hosted,
        profile: readOptionalString(body, 'profile'),
        baseUrl: readString(body, 'baseUrl'),
        api: readOptionalString(body, 'api') ?? 'openai-completions',
        authHeader: readOptionalBoolean(body, 'authHeader') ?? false,
        strictTools: readOptionalBoolean(body, 'strictTools') ?? false,
        ...deps.readDraftOverrides(body),
      }));
    }
  }
  return true;
}

function readPreferences(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '模型偏好格式无效');
  const item = value as Record<string, unknown>;
  const limit = (key: string, max: number) => {
    if (!Object.hasOwn(item, key)) return undefined;
    const number = item[key];
    if (number === null || number === '') return null;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || number > max)
      throw new HttpError(400, `Token 限制需在 1 到 ${max} 之间`);
    return number;
  };
  const mode = (key: string): CapabilityMode | undefined => {
    const mode = item[key];
    if (mode === undefined || mode === 'auto' || mode === 'supported' || mode === 'unsupported') return mode;
    throw new HttpError(400, '模型能力设置无效');
  };
  return { id: readString(item, 'id'), name: readOptionalString(item, 'name'),
    reasoningMode: mode('reasoningMode'), visionMode: mode('visionMode'),
    inputTokenLimit: limit('inputTokenLimit', Number.MAX_SAFE_INTEGER), maxTokens: limit('maxTokens', 1_000_000) };
}
