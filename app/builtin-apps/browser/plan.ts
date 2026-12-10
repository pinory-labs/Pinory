import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { resourcesDir } from "../../core/paths.ts";
import type { UiMcpToolConfig } from "../../core/types.ts";

export const browserRoot = join(resourcesDir, "apps", "pinory-browser");
export function createBrowserToolCatalog(file: string): () => UiMcpToolConfig[] {
  let cache: { stamp: string; tools: UiMcpToolConfig[] } | undefined;
  return () => {
    const stat = statSync(file);
    const stamp = `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
    if (cache?.stamp !== stamp) {
      cache = { stamp, tools: JSON.parse(readFileSync(file, "utf8")) };
    }
    return cache.tools;
  };
}

export const browserTools = createBrowserToolCatalog(join(browserRoot, "tools.json"));
