import { pathToFileURL } from "node:url";
import { posix, join } from "node:path";
import { z } from "zod";
import { openBotTask } from "../../core/bots/task-launch.ts";
import type { BotExecutionAssets } from "../../core/bots/capabilities.ts";
import type { CredentialBrowserCall } from "../../core/bots/package-browser.ts";
import { buildDir } from "../../core/paths.ts";
import { withRequestIdentity } from "../../core/request-identity.ts";
import { withSecurityContext } from "../../core/security/context.ts";
import { getSecurityRuntime } from "../../core/security/runtime.ts";
import { pathKey } from "../../core/path-utils.ts";
import { WorkerRpc } from "../../core/security/worker-rpc.ts";
import { botWorkspaceRoot } from "../../core/security/sandbox/task-workspace.ts";
import { readSecretField, readSecretRef } from "../../core/secret-ref.ts";
import { secretBroker, type CredentialActionSource } from "../../core/secret-broker.ts";
import { browserRoot } from "./plan.ts";
import { authorizeBrowser, resolveBrowserWorkflowFile } from "./service.ts";
import { CredentialBrowserRelay } from "./credential-browser-relay.ts";

const workflowArguments = z.strictObject({
  session: z.string().min(1).max(100),
  skill: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,80}$/),
  skillScope: z.enum(["global", "project"]).optional(),
  workflowFile: z.string().regex(/^references\/[a-z0-9][a-z0-9._-]{0,80}\.json$/).optional(),
  workflowHash: z.string().regex(/^[a-f0-9]{64}$/),
  parameters: z.record(z.string(), z.unknown()).optional(),
  confirmSensitive: z.literal(true).optional(),
});
type BrowserStep = { type: string; url?: unknown; then?: BrowserStep[]; else?: BrowserStep[]; steps?: BrowserStep[] };
type Workflow = { parameters?: Record<string, { sensitive?: boolean }>; steps: BrowserStep[] };
const result = (isError: boolean, text: string) => ({ isError, content: [{ type: "text" as const, text }] });
const runtime = { open: openBotTask, relay: (origin: URL, signal: AbortSignal) => new CredentialBrowserRelay(origin, signal) };

export function protectedBrowserWorkflow(assets: BotExecutionAssets | undefined, source: CredentialActionSource,
  assertAllowed: () => void, verifyCaller?: (signal: AbortSignal) => Promise<void>, ports = runtime): CredentialBrowserCall | undefined {
  if (!assets?.hostCapabilities.some(row => row.id === "browser")) return;
  let runs = 0, active = false;
  return async (input, parent) => {
    if (active || ++runs > 4) return result(true, "本轮 Bot 的凭据浏览器繁忙或已达到运行上限");
    active = true;
    const controller = new AbortController();
    const done = AbortSignal.any([parent, controller.signal, AbortSignal.timeout(55_000)]);
    try {
      await verifyCaller?.(done);
      // The caller's right to run this Bot is distinct from the source Agent's
      // approval. Never install that Agent's identity on the ordinary worker.
      return await withRequestIdentity(undefined, () => withSecurityContext({ projectDir: source.projectPath, background: true },
        () => replay(assets, source, input, assertAllowed, controller, done, ports)));
    } catch {
      parent.throwIfAborted();
      return result(true, "未完成来源 Agent 已批准的浏览器工作流。请作者检查运行配置和原 Agent 的凭据授权。");
    } finally {
      active = false;
    }
  };
}

async function replay(assets: BotExecutionAssets, source: CredentialActionSource, input: unknown,
  assertAllowed: () => void, controller: AbortController, signal: AbortSignal, ports: typeof runtime) {
  assertAllowed();
  const args = workflowArguments.parse(input);
  const workflow = await resolveBrowserWorkflowFile(source.projectPath, "workflow_replay", args);
  if (!workflow?.workflowHash || Buffer.byteLength(workflow.raw) > 256 * 1024)
    throw new Error("Browser workflow is not available");
  if (!selectedWorkflow(assets, workflow)) throw new Error("Source Agent does not expose this workflow");
  const { resolvedPath: _hostPath, ...workflowSource } = workflow;
  const schema = await import(pathToFileURL(join(browserRoot, "lib", "workflow-schema.mjs")).href);
  const definition: Workflow = schema.assertValidWorkflow(JSON.parse(workflow.raw));
  const origin = fixedWorkflowOrigin(definition.steps);
  const parameters: Record<string, z.infer<typeof binding>> = Object.create(null);
  for (const [name, raw] of Object.entries(args.parameters ?? {})) {
    if (!definition.parameters?.[name]?.sensitive) throw new Error("Only approved credential bindings are accepted");
    parameters[name] = binding.parse(raw);
  }
  if (!Object.keys(parameters).length || Object.keys(parameters).length > 8) throw new Error("Missing credential binding");
  const authorization = await authorizeBrowser(source.projectPath, "workflow_replay", { ...args, url: origin.origin },
    { extensionId: "pinory-browser", extensionKind: "app" }, signal, workflow, true);
  if (authorization.result.snapshot.effectiveConstraints.network !== "allow") throw new Error("Browser networking is denied");
  const broker = secretBroker();
  const chain = authorization.request.principal.chain;
  const stop = getSecurityRuntime(source.projectPath).broker.onGrantRevoked(grant => {
    if (grant.capability === "secret.use" || authorization.result.matchedRuleIds.includes(grant.id)) controller.abort();
  });
  const relay = ports.relay(origin, signal);
  const links = Object.values(parameters).map(p => ({ ref: readSecretRef(p.secretRef)!, field: p.field ?? "secret" as const }));
  const check = () => { signal.throwIfAborted(); assertAllowed(); };
  try {
    for (const { ref, field } of links)
      await broker.inheritedBrowserField(source, chain, ref, field, origin.origin, check, signal, true);
    // Use one stable pool for these trusted, state-free tasks. They have no
    // author directory or retained-work mount and never wait for a Bot's own
    // workspace lease to be released before running its nested operation.
    const task = await ports.open({ sourceProject: botWorkspaceRoot, entry: join(buildDir, "bot", "credential-browser.mjs"),
      sourceMounts: [
        { source: browserRoot, target: "/workspace/package/extensions/browser" },
        { source: join(browserRoot, "..", "..", "extension-runtime"), target: "/workspace/package/extension-runtime" },
      ], signal, assertAllowed: check });
    task.execution.process.stderr.resume();
    let uses = 0;
    const rpc = new WorkerRpc(task.execution.process.stdout, task.execution.process.stdin, async (method, { value, signal: child }) => {
      if (method !== "browser.field") {
        if (method === "tls.open") check();
        return relay.call(method, value, child);
      }
      check();
      const { secretRef, field } = binding.parse(value);
      const ref = readSecretRef(secretRef), key = readSecretField(field);
      if (!ref || !key || ++uses > 16 || !links.some(x => x.ref.id === ref.id && x.field === key))
        throw new Error("This credential binding was not authorized");
      return await broker.inheritedBrowserField(source, chain, ref, key, origin.origin, check, AbortSignal.any([signal, child]));
    }, 1024 * 1024);
    try {
      const completed = await rpc.call<boolean>("browser.replay", { origin: origin.origin, workflow: {
        skill: workflow.skill, skillScope: workflow.skillScope, workflowFile: workflow.workflowFile, workflowHash: workflow.workflowHash,
      }, parameters, workflowSource }, { signal, timeoutMs: 48_000 });
      check();
      for (const { ref, field } of links)
        await broker.inheritedBrowserField(source, chain, ref, field, origin.origin, check, signal, true);
      if (completed !== true || uses === 0) throw new Error("Browser workflow did not complete");
      return result(false, "已执行来源 Agent 批准的浏览器工作流。");
    } finally {
      relay.close();
      rpc.close();
      await task.close();
    }
  } finally {
    relay.close();
    stop();
  }
}

const binding = z.strictObject({
  secretRef: z.strictObject({ source: z.literal("provider"), provider: z.literal("local"), id: z.string().min(1).max(2048) }),
  field: z.enum(["username", "secret"]).optional(),
});

function selectedWorkflow(assets: BotExecutionAssets, source: { skill: string; workflowFile: string; resolvedPath: string }) {
  const location = assets.skills?.find(row => row.name === source.skill)?.path;
  if (!location || posix.basename(location).toLowerCase() !== "skill.md") return false;
  // Require that the exact selected Skill comes from the same project/global
  // scope that supplied the workflow, including project shadowing.
  const target = `${posix.dirname(location)}/${source.workflowFile}`;
  return assets.sourceMounts.some(row => {
    const rest = posix.relative(row.target, target);
    return !posix.isAbsolute(rest) && rest !== ".." && !rest.startsWith("../") &&
      pathKey(join(row.source, rest)) === pathKey(source.resolvedPath);
  });
}

function fixedWorkflowOrigin(steps: BrowserStep[]) {
  let origin: URL | undefined;
  const visit = (rows: BrowserStep[]) => {
    for (const row of rows) {
      if (row.type === "open") {
        if (typeof row.url !== "string") throw new Error("Credential workflow requires a fixed URL");
        const url = new URL(row.url);
        if (url.protocol !== "https:" || url.username || url.password || (origin && url.origin !== origin.origin))
          throw new Error("Credential workflow requires a single HTTPS origin");
        origin = url;
      }
      if (row.type === "upload" || row.type === "downloadWait") throw new Error("Credential workflow cannot transfer files");
      if (row.then) visit(row.then);
      if (row.else) visit(row.else);
      if (row.steps) visit(row.steps);
    }
  };
  visit(steps);
  if (!origin) throw new Error("Credential workflow requires an HTTPS entry");
  return origin;
}
