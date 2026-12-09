export const accountModelProviderLabel = '账号自带模型';

export function displayModelProvider(provider: string, name?: string): string {
  if (name && name !== provider) return name;
  return provider.startsWith('account_') ? accountModelProviderLabel : provider;
}

/** Older conversation entries and provider errors can contain a persisted routing ID. */
export function displayModelError(message: string): string {
  return message.replace(/\baccount_[a-f\d]{24}(?:\.[a-f\d-]{36})?_(?:openai_(?:responses|completions)|anthropic_messages)\b/gi, accountModelProviderLabel);
}
