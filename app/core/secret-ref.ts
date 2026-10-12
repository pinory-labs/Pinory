export type SecretRef = {
  source: "provider";
  provider: string;
  id: string;
};

export const secretFields = ["secret", "username"] as const;
export type SecretField = (typeof secretFields)[number];
export type SecretResolveOptions = {
  field?: SecretField;
};

const providerPattern = /^[a-z0-9][a-z0-9-]{0,63}$/i;
const actionPattern = /^[a-z][a-z0-9:_-]{0,127}$/i;

export function readSecretRef(value: unknown): SecretRef | undefined {
  if (!isRecord(value) || value.source !== "provider") return undefined;
  if (Object.keys(value).some(key => !["source", "provider", "id"].includes(key))) return undefined;
  const provider = readSecretName(value.provider);
  const id = typeof value.id === "string" ? value.id.trim() : "";
  if (!provider || !id || id.length > 2048) return undefined;
  return { source: "provider", provider, id };
}

export function sameSecretRef(left: SecretRef, right: SecretRef): boolean {
  return left.source === right.source && left.provider === right.provider && left.id === right.id;
}

export function secretRefKey(ref: SecretRef): string {
  return `${ref.source}:${ref.provider}:${ref.id}`;
}

export function readSecretAction(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const action = value.trim();
  return actionPattern.test(action) ? action : undefined;
}

export function readSecretField(value: unknown): SecretField | undefined {
  return secretFields.includes(value as SecretField) ? value as SecretField : undefined;
}

function readSecretName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.trim().toLowerCase();
  return providerPattern.test(name) ? name : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
