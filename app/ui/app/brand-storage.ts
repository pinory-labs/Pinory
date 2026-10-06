export function readBrandStorage(key: string): string | null {
  try {
    const storage = window.localStorage;
    const legacyKey = key.replace(/^pinory\./, "piagentui.");
    const current = storage.getItem(key);
    const legacy = storage.getItem(legacyKey);
    if (current !== null || legacy !== null) {
      const value = current ?? legacy!;
      storage.setItem(key, value);
      if (legacyKey !== key) storage.removeItem(legacyKey);
      return value;
    }
  } catch {
    // Restricted storage must not prevent opening Studio.
  }
  return null;
}
