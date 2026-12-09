import { randomUUID } from 'node:crypto';
import { controlPlane } from '../control-plane/index.ts';

export type AccountModelGrant = { key: string; token: string; modelApiBase: string };

/** Account credentials and request identity belong to the authorized gateway. */
export function accountModelRequest(accountId: string, connection: { baseUrl: string; api: string }, projectDir?: string,
  transport = globalThis.fetch, grant?: Pick<AccountModelGrant, "key" | "token">, ownerId?: string) {
  const key = grant?.key ?? randomUUID();
  const suffix = connection.api === 'openai-responses' ? '/responses'
    : connection.api === 'anthropic-messages' ? '/messages' : '/chat/completions';
  const endpoint = new URL(connection.baseUrl + suffix);
  // Pi's Anthropic SDK appends /v1/messages to an API root; the account
  // directory already publishes a versioned prefix used by every protocol.
  const sdkPath = connection.api === 'anthropic-messages'
    ? new URL(connection.baseUrl + '/v1/messages').pathname : endpoint.pathname;
  const transformHeaders = async (headers: Record<string, string | null>): Promise<Record<string, string | null>> => {
    const project = projectDir ? controlPlane().projects.findByPath(projectDir)?.id : undefined;
    const token = grant?.token ?? await (await import('./index.ts')).serviceAccounts().modelToken(accountId, connection.baseUrl, projectDir, ownerId);
    const forwarded = Object.fromEntries(Object.entries(headers).filter(([name]) =>
      !['authorization', 'x-api-key', 'idempotency-key', 'x-pinory-system'].includes(name.toLowerCase())));
    return { ...forwarded, authorization: 'Bearer ' + token, 'idempotency-key': key,
      // Explicit null suppresses the Anthropic SDK's configured API key fallback.
      'x-api-key': null, ...(project ? { 'x-pinory-system': project } : {}) };
  };
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== endpoint.origin || url.pathname !== endpoint.pathname && url.pathname !== sdkPath || url.username || url.password)
      throw new Error('账号模型请求地址与授权的模型网关不一致');
    if (url.pathname !== endpoint.pathname) {
      url.pathname = endpoint.pathname;
      if (input instanceof Request) {
        input = new Request(url, { method: input.method, headers: input.headers, signal: input.signal, body: input.body,
          ...(input.body ? { duplex: 'half' } : {}) } as RequestInit);
      } else input = url;
    }
    return transport(input, { ...init, redirect: 'error' });
  };
  return { transformHeaders, fetch };
}
