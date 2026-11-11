import { readdirSync } from "node:fs";
import { resourceAppsDir, resourceExtensionsDir } from "../../app/core/paths.ts";

/** Unit fixtures opt into the extensions they exercise, never live builtin services. */
export function disabledBuiltinExtensions() {
  const entries = (directory: string) => Object.fromEntries(readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => [entry.name, { enabled: false }]));
  return { apps: { entries: entries(resourceAppsDir) }, plugins: { entries: entries(resourceExtensionsDir) } };
}
