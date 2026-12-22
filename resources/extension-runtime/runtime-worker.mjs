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
  // Progress is opt-in and line framed. The final result has no newline and
  // remains private to the launcher. Never forward process output as progress.
  let lastStage, lastSent = -Infinity;
  const onProgress = options.reportProgress ? progress => {
    const now = performance.now();
    const finished = progress.stage === "packages" && progress.completed === progress.total;
    if (!finished && progress.stage === lastStage && now - lastSent < 250) return;
    lastStage = progress.stage;
    lastSent = now;
    process.stdout.write(JSON.stringify(progress) + "\n");
  } : undefined;
  const result = await prepareExtensionEnvironment({ ...options, run, onProgress });
  preparationStages.push({ stage: "runtime-preparation", durationMs: performance.now() - started });
  process.stdout.write(JSON.stringify({ ...result, preparationStages }));
} catch (error) {
  console.error(JSON.stringify({ message: error instanceof Error ? error.message : String(error), code: error.code,
    stage: error.stage, directory: error.directory, storage: error.storage, language: error.language, networkRequired: error.networkRequired,
    missingBytes: error.missingBytes }));
  // A completed prerequisite may be followed by another language needing
  // approval. Let the Supervisor retain that progress, never a failed install.
  process.exitCode = ["EXTENSION_DEPENDENCY_MUTATION_REQUIRED", "EXTENSION_DEPENDENCY_INSTALLATION_REQUIRED",
    "RUNTIME_INSTALLATION_REQUIRED"].includes(error.code) ? 75 : 1;
}
