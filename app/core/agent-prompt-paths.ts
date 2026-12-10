import { dirname } from "node:path";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { docsReadmeFile } from "./paths.ts";
import { nativeCanonicalPath } from "./security/resources.ts";
import { ExecutionPathContext } from "./security/execution-path-context.ts";
import { readProjectRuntimeSettings } from "./project-settings.ts";
import { currentProjectExecutionGeneration } from "./project-execution-gate.ts";

/** Change Pi's model-facing view, never its host session/storage directory. */
export const agentPromptPaths: ExtensionFactory = pi => {
  let cached: { key: string; paths: ExecutionPathContext } | undefined;
  pi.on("before_agent_start", (event, ctx) => {
    const prompt = event.systemPromptOptions;
    const isolated = readProjectRuntimeSettings(ctx.cwd).executionMode === "project-isolated";
    // Pi already loaded this catalog. Reuse it; do not discover extensions or
    // scan Skill directories on every turn. Canonicalize only when it changes.
    const skillRoots = prompt.skills.map(skill => dirname(skill.filePath));
    const files = prompt.contextFiles.map(file => file.path);
    const key = JSON.stringify([ctx.cwd, isolated, currentProjectExecutionGeneration(ctx.cwd), skillRoots, files]);
    if (cached?.key !== key) cached = {
      key,
      paths: new ExecutionPathContext(ctx.cwd, { isolated, resources: [
        ...skillRoots.map(path => ({ path: nativeCanonicalPath(path), directory: true, executable: true })),
        ...files.map(path => ({ path: nativeCanonicalPath(path), directory: false, executable: false }))
      ] })
    };
    const view = cached.paths;
    prompt.cwd = ".";
    prompt.skills = prompt.skills.map(skill => ({ ...skill,
      filePath: view.executionPath(skill.filePath), baseDir: view.executionPath(skill.baseDir) }));
    prompt.contextFiles = prompt.contextFiles.map(file => ({ ...file, path: view.displayPath(file.path) }));
    // Pi's own default docs live in the host installation's node_modules,
    // which is deliberately not exposed to isolated projects.
    prompt.sections.docs = `For questions about Pinory, start with ${view.executionPath(docsReadmeFile)} and follow its links to the relevant documentation.`;
  });
};
