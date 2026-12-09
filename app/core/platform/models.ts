import type { ModelsConfigFile } from '../model-config.ts';
import type { ServiceAccounts } from './accounts.ts';
import { accountModelProviderLabel } from '../../shared/model-display.ts';

import type { AccountModelCatalog } from '../../shared/platform-services.ts';
export type { AccountModelCatalog } from '../../shared/platform-services.ts';
export type AccountModelCatalogEntry = { id: string; name: string; catalog?: AccountModelCatalog };
let connected: ((ownerId?: string) => AccountModelCatalogEntry[]) | undefined;
export function useAccountModelSource(accounts: ServiceAccounts): void { connected = ownerId => accounts.modelCatalogs(ownerId); }
export function clearAccountModelSource(): void { connected = undefined; }

// Gateway catalog names describe the service protocol. Adapt them here, so
// the model runtime and all callers use the same stable Pi provider IDs.
const runtimeApis = new Map([
  ['openai-chat', 'openai-completions'], ['openai-completions', 'openai-completions'],
  ['openai-responses', 'openai-responses'],
  ['anthropic', 'anthropic-messages'], ['anthropic-messages', 'anthropic-messages'],
]);
export function readAccountModels(ownerId?: string) {
  const providers: ModelsConfigFile['providers'] = {};
  let defaultModel: { provider: string; modelId: string } | null = null;
  const accounts = (connected?.(ownerId) ?? []).filter(account => account.catalog?.apiBase);
  for (const account of accounts) {
    const catalog = account.catalog!;
    const apiBase = catalog.apiBase!;
    const order = catalog.preferences.model_order;
    const items = [...catalog.items].sort((a, b) => {
      const x = order.indexOf(a.id), y = order.indexOf(b.id);
      return (x < 0 ? order.length : x) - (y < 0 ? order.length : y);
    });
    for (const model of items) {
      if (catalog.preferences.selection && !catalog.preferences.selection.includes(model.id)) continue;
      const api = runtimeApis.get(model.protocol);
      if (!api) continue;
      const name = 'account_' + account.id + '_' + api.replaceAll('-', '_');
      const provider = providers[name] ??= { name: accountModelProviderLabel, baseUrl: apiBase, api,
        apiKey: 'pinory-service:' + account.id, authHeader: true, models: [] };
      provider.models!.push({ id: model.id, name: model.name });
      if (!defaultModel && model.id === catalog.preferences.default_model) defaultModel = { provider: name, modelId: model.id };
    }
  }
  return { providers, defaultModel };
}
