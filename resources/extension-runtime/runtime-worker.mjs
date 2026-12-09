import { prepareExtensionEnvironment, executeProcess } from "./runtime-manager.mjs";
import { ensureRuntimeLayout, runtimeEnvironment } from "./runtime-environment.mjs";
let input = "";
for await (const chunk of process.stdin) input += chunk;
try {
  const options = JSON.parse(input);
  const preparationStages = [];
  let started = performance.now();
  if (options.layout.root === "/pinory") {
    const assigned = Object.fromEntries(["PINORY_AGENT_DIR", "PINORY_PROJECT_DIR", "TEMP", "TMP", "TMPDIR"]
      .filter(key => options.env[key] !== undefined).map(key => [key, options.env[key]]));
    options.env = { ...runtimeEnvironment(options.layout, options.env),
      // Allocation belongs to the host's execution scope, not the install layout.
      // In particular, do not redirect /tmp back onto a mapped runtime-home.
      ...assigned };
    ensureRuntimeLayout(options.layout, { commands: false });
  }
  preparationStages.push({ stage: "runtime-layout", durationMs: performance.now() - started });
  const run = async (executable, args, settings) => {
    const started = performance.now();
    try { return await executeProcess(executable, args, settings); }
    finally { preparationStages.push({ stage: args.includes("--version") || ["--list-runtimes", "--list-sdks"].includes(args[0]) ? "runtime-probe"
      : args.includes("ci") ? "dependency-install" : "runtime-subprocess", durationMs: performance.now() - started }); }
  };
  started = performance.now();
  const result = await prepareExtensionEnvironment({ ...options, run });
  preparationStages.push({ stage: "runtime-preparation", durationMs: performance.now() - started });
  process.stdout.write(JSON.stringify({ ...result, preparationStages }));
} catch (error) {
  console.error(JSON.stringify({ message: error instanceof Error ? error.message : String(error), code: error.code,
    stage: error.stage, directory: error.directory, storage: error.storage, language: error.language, networkRequired: error.networkRequired }));
  process.exitCode = 1;
}
