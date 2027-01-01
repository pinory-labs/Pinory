import type { IncomingMessage } from 'node:http';
import { currentRequestIdentity } from '../core/request-identity.ts';
import { HttpError, readJsonBody, sessionImportBodyMaxBytes } from './http.ts';
import { controlPlane } from '../core/control-plane/index.ts';
import type { UiModelsConfig } from '../core/model-config.ts';
import { isExtensionHttpRoute } from './extension-http-routes.ts';

/** The settings transport is write-only for all credential owners. */
export function modelConfigForCaller<T extends UiModelsConfig>(config: T): T {
  return { ...config,
    providers: config.providers.map(({ credentialRevision, ...provider }) => ({ ...provider, apiKey: '' })),
    capabilityModels: Object.fromEntries(Object.entries(config.capabilityModels).map(([kind, group]) => [kind, { ...group,
      models: group.models.map(model => ({ ...model, apiKey: '' })),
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
