import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resourcesDir } from "../../core/paths.ts";
import type { UiMcpToolConfig } from "../../core/types.ts";

export const browserRoot = join(resourcesDir, "apps", "pinory-browser");
let schemas: UiMcpToolConfig[] | undefined;
export function browserTools(): UiMcpToolConfig[] {
  return schemas ??= JSON.parse(readFileSync(join(browserRoot, "tools.json"), "utf8"));
}
