export const workspaceThemeDataApi = "/api/workspace-presentation/data";
export const workspaceThemeDataBytes = 64 * 1024;

export type ThemeDataValue = null | boolean | number | string | ThemeDataValue[] | { [key: string]: ThemeDataValue };
export type ThemeData = Record<string, ThemeDataValue>;
export type ThemeDataSnapshot = { revision: string | null; data: ThemeData; inherited?: boolean };

/** A bounded JSON document. Keys are opaque to the store, never file names. */
export function isThemeData(value: unknown): value is ThemeData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const stack: [unknown, number][] = [[value, 0]];
  let count = 0;
  while (stack.length) {
    const [item, depth] = stack.pop()!;
    if (++count > 8192 || depth > 8) return false;
    if (item === null || typeof item === "boolean" || typeof item === "string" && item.length <= 4096 ||
      typeof item === "number" && Number.isFinite(item)) continue;
    if (!item || typeof item !== "object") return false;
    if (Array.isArray(item)) {
      if (item.length > 1024) return false;
      for (const child of item) stack.push([child, depth + 1]);
    } else {
      if (Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) return false;
      const entries = Object.entries(item);
      if (entries.length > 1024) return false;
      for (const [key, child] of entries) {
        if (!key || key.length > 256 || /[\p{Cc}\p{Cf}]/u.test(key) ||
          key === "__proto__" || key === "constructor" || key === "prototype") return false;
        stack.push([child, depth + 1]);
      }
    }
  }
  return true;
}
