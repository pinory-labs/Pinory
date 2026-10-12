import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// This helper runs in a clean child process so PLAYWRIGHT_BROWSERS_PATH is
// scoped to one installation. The browser worker can serve multiple projects
// in one process, and Playwright reads this environment variable at import
// time.
const require = createRequire(import.meta.url);
const playwrightCore = dirname(require.resolve("playwright-core"));
const registryModule = resolve(playwrightCore, "lib", "server", "registry", "index.js");

try {
  const { registry } = await import(pathToFileURL(registryModule).href);
  const browser = registry.findExecutable(process.argv[2] ?? "chromium");
  if (!browser) throw new Error("Playwright does not provide a Chromium build for this platform");
  await registry.install([browser], false);
} catch (error) {
  console.error(error instanceof Error ? error.stack || error.message : String(error));
  process.exitCode = 1;
}
