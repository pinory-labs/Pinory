import { z } from 'zod';
import type { AccountModelCatalog, ServiceDirectory } from '../../shared/platform-services.ts';
import { readServiceJson } from './http.ts';

type ModelService = NonNullable<ServiceDirectory['models']>;
const modelsSchema = z.object({ apiBase: z.url().nullable(), resource: z.url(),
  wallet: z.object({ unitLabel: z.string().trim().min(1).max(12) }).optional(),
  items: z.array(z.object({ id: z.string(), name: z.string(), protocol: z.string() })).max(500) });
const preferencesSchema = z.object({
  selection: z.array(z.string()).nullable(), model_order: z.array(z.string()), default_model: z.string().nullable(),
});

export function modelIdentity(models: ServiceDirectory['models'] | undefined) {
  return models && JSON.stringify([models.url, models.preferences, models.modelApiBase, models.modelResource]);
}

export async function loadModelCatalog(models: ModelService, token: string, signal: AbortSignal): Promise<AccountModelCatalog> {
  const read = async (url: string) => {
    const response = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal, redirect: 'error' });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('模型目录暂不可用');
    }
    return readServiceJson(response);
  };
  const [catalog, preferences] = await Promise.allSettled([read(models.url), read(models.preferences)]);
  if (catalog.status === 'rejected' || preferences.status === 'rejected') throw new Error('模型目录暂不可用');
  const { wallet, ...parsed } = modelsSchema.parse(catalog.value);
  if (parsed.resource !== models.modelResource || parsed.apiBase !== models.modelApiBase)
    throw new Error('模型服务身份不匹配');
  return { ...parsed, preferences: preferencesSchema.parse(preferences.value),
    ...(wallet ? { unitLabel: wallet.unitLabel } : {}) };
}
