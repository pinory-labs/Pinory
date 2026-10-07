import { capabilityConnectionBaseUrl, recommendedCapabilityApi } from './provider-profiles.ts';
import type { CapabilityProtocolKind } from './model-capability-protocols.ts';

export type ModelConnectionProvider = {
  name?: string; profile?: string; baseUrl: string; api?: string; apiKey?: string; authHeader?: boolean;
};
export type ModelConnectionOverride = {
  api?: string; baseUrl?: string; apiKey?: string; authHeader?: boolean; protocolMode?: 'auto' | 'manual';
};

// Resolve inheritance once, before choosing the transport. Credentials remain opaque here.
export function resolveModelConnection(provider: ModelConnectionProvider | undefined, model: ModelConnectionOverride = {}, kind?: CapabilityProtocolKind) {
  const api = kind
    ? model.protocolMode === 'auto' ? recommendedCapabilityApi(kind, provider) : model.api || recommendedCapabilityApi(kind, provider)
    : model.api || provider?.api || 'openai-completions';
  const baseUrl = (model.baseUrl?.trim() || (kind ? capabilityConnectionBaseUrl(kind, provider) : provider?.baseUrl) || '').replace(/\/+$/, '');
  return {
    profile: provider?.profile, api, baseUrl,
    apiKey: model.apiKey?.trim() || provider?.apiKey?.trim() || '',
    authHeader: model.authHeader ?? provider?.authHeader ?? false,
    addressInherited: !model.baseUrl?.trim(),
    credentialInherited: !model.apiKey?.trim(),
    protocolInherited: kind ? model.protocolMode === 'auto' : !model.api
  };
}
