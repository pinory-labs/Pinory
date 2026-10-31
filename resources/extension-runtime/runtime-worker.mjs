import { prepareExtensionEnvironment, executeProcess } from "./runtime-manager.mjs";
import { ensureRuntimeLayout, runtimeEnvironment } from "./runtime-environment.mjs";
let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const options = JSON.parse(input);
  if (options.layout.root === "/pinory") {
    options.env = { ...runtimeEnvironment(options.layout, options.env),
      // These paths are supplied by the host's scope allocator, not the installation layout.
      PINORY_AGENT_DIR: options.env.PINORY_AGENT_DIR, PINORY_PROJECT_DIR: options.env.PINORY_PROJECT_DIR };
    ensureRuntimeLayout(options.layout, { commands: false });
  }
  const result = await prepareExtensionEnvironment({ ...options, run: executeProcess });
  process.stdout.write(JSON.stringify(result));
} catch (error) {
  console.error(JSON.stringify({ message: error instanceof Error ? error.message : String(error), code: error.code,
    stage: error.stage, directory: error.directory, networkRequired: error.networkRequired }));
  process.exitCode = 1;
}
