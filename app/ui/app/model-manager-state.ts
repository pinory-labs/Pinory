export function catalogModelIds(fetched: readonly string[], pending: ReadonlySet<string>): string[] {
  const ids = new Set(fetched.map(id => id.trim()).filter(Boolean));
  // A provider refresh must not hide an unsaved selection from the user.
  for (const id of pending) ids.add(id);
  return [...ids];
}

export function nextProviderId(base: string, existingIds: string[]): string {
  const normalized = base.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "custom";
  if (!existingIds.includes(normalized)) return normalized;
  let index = 2;
  while (existingIds.includes(normalized + "-" + index)) index++;
  return normalized + "-" + index;
}

export function modelConfigFingerprint(value: unknown): string {
  return JSON.stringify(value);
}
