import type { IncomingMessage } from 'node:http';
import { currentRequestIdentity } from '../core/request-identity.ts';
import { HttpError, readJsonBody, sessionImportBodyMaxBytes } from './http.ts';
import { controlPlane } from '../core/control-plane/index.ts';
import type { UiModelsConfig } from '../core/model-config.ts';
import { readRawModelsConfigFile } from '../core/model-config-storage.ts';
import { isExtensionHttpRoute } from './extension-http-routes.ts';

/** Inherited credentials may be used by the broker, never disclosed to a hosted user. */
export function modelConfigForCaller<T extends UiModelsConfig>(config: T): T {
  const hosted = currentRequestIdentity()?.provider === 'oidc' || config.scope === 'global' && config.canEditGlobalModels === false;
  const local = hosted && config.scope === 'project' && config.projectPath ? readRawModelsConfigFile(config.projectPath) : undefined;
  const record = (value: unknown): Record<string, any> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {};
  const groups = record(record(local?.pinory).capabilityModels);
  return { ...config,
    providers: config.providers.map(provider => provider.source === 'account' ? { ...provider, apiKey: '' } : !hosted ? provider : ({ ...provider,
      // A project override of a display name does not confer ownership of the inherited key.
      apiKey: String(record(local?.providers[provider.name]).apiKey ?? ''), modelOverrides: undefined,
    })),
    capabilityModels: !hosted ? config.capabilityModels : Object.fromEntries(Object.entries(config.capabilityModels).map(([kind, group]) => [kind, { ...group,
      models: group.models.map(model => { const own = (groups[kind]?.models ?? []).find((item: any) => item.id === model.id && (item.provider ?? '') === model.provider);
        return { ...model, apiKey: typeof own?.apiKey === 'string' ? own.apiKey : '' }; }),
    }])) as UiModelsConfig['capabilityModels'],
  };
}

/** Host administration remains local. System access is additionally enforced by the project repository and broker. */
export async function assertExternalTransportAccess(request: IncomingMessage, url: URL): Promise<void> {
  if (currentRequestIdentity()?.provider !== 'oidc') return;
  const path = url.pathname, write = !['GET', 'HEAD', 'OPTIONS'].includes(request.method ?? 'GET');
  if (/^\/api\/(?:default-cwd|cwd|models-auth|security\/runner-(?:status|config|check)|project-name|project-delete)(?:\/|$)/.test(path)
    || path === '/api/projects' && write) throw new HttpError(403, '此操作仅供宿主管理员使用');
  // The HTTP dispatchers authorize the bound project. Business parameters belong
  // to the extension, and reading them here would consume its upload stream.
  if (isExtensionHttpRoute(path)) return;
  const project = (id: unknown) => {
    if (typeof id !== 'string' || !controlPlane().projects.find(id)) throw new HttpError(404, '系统不存在或无访问权');
  };
  for (const id of url.searchParams.getAll('projectId')) project(id);
  if (write && ['scope', 'targetScope'].some(key => ['global', 'system'].includes(url.searchParams.get(key) ?? ''))) throw new HttpError(403, '只能修改当前系统内的配置和资源');
  // The Bot handler validates a closed request schema for both JSON and
  // multipart. It owns the stream; its project binding comes only from the URL.
  if (path === '/api/bots' || path.startsWith('/api/bots/')) return;
  if (write && request.headers['content-type']?.startsWith('application/json')) {
    const body = await readJsonBody(request, path === '/api/sessions/import' ? sessionImportBodyMaxBytes : undefined);
    const inspect = (value: unknown, depth = 0): void => {
      if (depth > 8 || !value || typeof value !== 'object') return;
      for (const [key, item] of Object.entries(value)) {
        const modelScope = depth === 0 && key === 'scope' && item === 'global'
          && /^\/api\/models-config\/(provider|capabilities|typed-models|selection|preferences)$/.test(path);
        if (!modelScope && ['scope', 'targetScope'].includes(key) && ['global', 'system'].includes(String(item))) throw new HttpError(403, '只能修改当前系统内的配置和资源');
        if (key === 'projectId' && item !== undefined) project(item);
        inspect(item, depth + 1);
      }
    }; inspect(body);
  }
}
