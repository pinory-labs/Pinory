/** The same Pi tool implementations, without loading sessions, models or the CLI. */
async function loadTools(): Promise<typeof import("@earendil-works/pi-coding-agent/tools")> {
  let entry: string;
  try {
    entry = import.meta.resolve("@earendil-works/pi-coding-agent/tools");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
    // Existing runner images may have the same Pi build without the tools
    // export. Load its tool module directly; don't initialize the Pi CLI and
    // session stack for a worker that only provides filesystem tools.
    const root = import.meta.resolve("@earendil-works/pi-coding-agent");
    entry = new URL("./core/tools/index.js", root).href;
    try { return await import(entry); }
    catch (cause) {
      const missing = cause as NodeJS.ErrnoException & { url?: string };
      if (missing.code !== "ERR_MODULE_NOT_FOUND" || missing.url !== entry) throw cause;
      entry = root;
    }
  }
  return import(entry);
}

const tools = await loadTools();
export const { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition,
  createLocalBashOperations, createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition } = tools;
