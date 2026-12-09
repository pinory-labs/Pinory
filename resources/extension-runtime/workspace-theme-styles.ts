export const workspaceStylesheetLimit = 4 * 1024;
const properties = {
  "color": /^#[a-f0-9]{6}$/i,
  "background-color": /^#[a-f0-9]{6}$/i,
  "border-color": /^#[a-f0-9]{6}$/i,
  "border-radius": /^(?:[0-9]|[12][0-9]|3[0-2])px$/,
} as const;
const parts = {
  desktop: ["background-color"],
  window: ["background-color", "border-color", "border-radius"],
  titlebar: ["color", "background-color", "border-color"],
  navigation: ["color", "background-color", "border-color"],
  page: ["background-color"],
  cell: ["color", "background-color", "border-color", "border-radius"],
  card: ["color", "background-color", "border-color", "border-radius"],
  list: ["color", "background-color", "border-color", "border-radius"],
  directory: ["color", "background-color", "border-color"],
  conversation: ["color", "background-color", "border-color"],
  inspector: ["color", "background-color", "border-color"],
} as const satisfies Record<string, readonly (keyof typeof properties)[]>;

/**
 * A declaration file for host-owned parts. ZIP bytes never become a browser
 * stylesheet. The host inserts only these checked values into fixed variables.
 */
export function parseWorkspaceStylesheet(bytes: Uint8Array): Record<`--workspace-skin-${string}`, string> {
  const fail = (): never => { throw new WorkspaceThemeValidationError("界面样式无效：请检查可用部件、属性和取值"); };
  if (bytes.byteLength > workspaceStylesheetLimit) fail();
  const result: Record<`--workspace-skin-${string}`, string> = {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let source: string;
  try { source = decoder.decode(bytes); }
  catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw new WorkspaceThemeValidationError("界面样式必须使用 UTF-8");
  }
  let rest = source.replace(/\/\*[\s\S]*?\*\//g, " ").trim();
  while (rest) {
    const rule = /^([a-z]+(?:-[a-z]+)*)\s*\{\s*([^{}]+)\}/.exec(rest);
    if (!rule || !Object.hasOwn(parts, rule[1])) return fail();
    const part = rule[1] as keyof typeof parts;
    const declared = rule[2].trim().replace(/;$/, "").trim();
    if (!declared) return fail();
    for (const declaration of declared.split(";")) {
      const match = /^\s*([a-z-]+)\s*:\s*([#a-z0-9]+)\s*$/i.exec(declaration);
      if (!match || !(parts[part] as readonly string[]).includes(match[1])) return fail();
      const property = match[1] as keyof typeof properties;
      const key = `--workspace-skin-${part}-${property === "color" ? "ink" : property}` as const;
      if (Object.hasOwn(result, key) || !properties[property].test(match[2])) return fail();
      result[key] = match[2];
    }
    rest = rest.slice(rule[0].length).trim();
  }
  if (!Object.keys(result).length) fail();
  return result;
}
import { WorkspaceThemeValidationError } from "./workspace-theme-validation.ts";
