import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resourcesDir } from "../paths.ts";
import type { UiMcpToolConfig } from "../types.ts";

export const browserRoot = join(resourcesDir, "extensions", "pinory-browser");
let schemas: UiMcpToolConfig[] | undefined;
export function coreBrowserTools(): UiMcpToolConfig[] {
  return schemas ??= JSON.parse(readFileSync(join(browserRoot, "tools.json"), "utf8"));
}
