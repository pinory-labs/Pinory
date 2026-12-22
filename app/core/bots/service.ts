import { controlDatabaseFile, controlPlane } from "../control-plane/index.ts";
import {
  currentRequestIdentity,
  withRequestIdentity,
} from "../request-identity.ts";
import { findProject } from "../project-store.ts";
import { projectStorageFailure } from "../project-storage-policy.ts";
import {
  acquireProjectTask,
  type ProjectTaskLease,
} from "../project-execution-gate.ts";
import {
  listProjectAgents,
  readProjectAgent,
  readProjectAgentPreferences,
  resolveProjectAgent,
} from "../project-agents.ts";
import {
  BotRepository,
  digest,
  type BotDefinition,
  type BotVersion,
  type BotInput,
  type BotExecutionInput,
} from "./repository.ts";
import { botSourceProjectIssue, type BotProfilePatch, type BotRunProgress } from "../../shared/bots.ts";
import { workspaceShellPolicy } from "../workspace-policy.ts";
import { BotAccountPlatform } from "./account-platform.ts";
import { hostStateDir } from "../paths.ts";
import { PlatformCredentials } from "../platform/credentials.ts";
import {
  BotScheduledTaskSource,
  scheduledPushCaller,
  type ConversationOccurrence,
} from "./task-dispatcher.ts";
import {
  BotAuthorizationEnded,
  BotExecutionAuthority,
} from "./execution-authority.ts";
import { assertBotSourceProject, BotRunFailure, BotServiceError } from "./failure.ts";
import { hostedBotConfiguration } from "./configuration.ts";
import { BotInvocationTransport, botCallerId } from "./invocation.ts";
import { HostIntegrationError, hostConnection } from "../platform/hosts.ts";
import { BotPoolRetirement } from "./pool-retirement.ts";
import { BotMaintenance } from "./maintenance.ts";
import {
  botVersionExtensionSelection,
  installedBotCapabilities,
  resolveBotLoadout,
  sourceAllowsBotCapabilities,
  type BotExecutionAssets,
} from "./capabilities.ts";
import {
  prepareBotVersion,
  resolveBotAgentProfile,
  resolveBotProjectModelRuntime,
  runBotModel,
} from "./model-runtime.ts";
import {
  botDataAccessCatalog,
  effectiveBotDataAccess,
  botMountableDataAccess,
  readBotDataAccess,
  validateBotDataAccess,
} from "./data-access.ts";
import { botInheritsLocalVault, type BotDataAccessPolicy } from "../../shared/bots.ts";
import { assertCredentialProvider, credentialActionTools } from "../credential-actions.ts";
import { protectedBrowserWorkflow } from "../../builtin-apps/browser/credential-browser.ts";
import { admissionDecline, reconcileBotUsage } from "./settlement.ts";
import { botSourceReadiness } from "./source-readiness.ts";
import type { BotModelUsage } from "./model-usage.ts";
import { serviceAccounts } from "../platform/index.ts";
import { BotRunChanges } from "./run-changes.ts";

const options = {
  timeoutMs: 120_000,
  maxOutputTokens: 8_192,
  maxResultBytes: 256_000,
  retentionMs: 30 * 86_400_000,
};
function persistFailure(
  repo: BotRepository,
  id: string,
  timeout: AbortSignal,
  error: unknown,
) {
  const code = timeout.aborted
    ? "timeout"
    : error instanceof BotAuthorizationEnded
      ? "authorization"
      : error instanceof BotRunFailure
        ? error.code
        : "execution";
  repo.fail(id, code);
  if (error instanceof BotRunFailure && error.diagnostic)
    console.warn(`[Pinory] Bot ${id}: ${code}/${error.diagnostic}`);
}

function persistOutput(
  repo: BotRepository,
  id: string,
  output: import("./agent-execution.ts").BotOutput & { usage?: BotModelUsage },
) {
  if (Buffer.byteLength(output.text) > options.maxResultBytes)
    throw new BotRunFailure("delivery", "output_limit");
  try {
    return repo.complete(id, output);
  } catch (cause) {
    if (cause instanceof BotRunFailure) throw cause;
    if (projectStorageFailure(cause)) throw new BotRunFailure("storage", "result_persistence", cause);
    throw new BotRunFailure("delivery", "result_persistence", cause);
  }
}

function assertSourceAccess(bot: BotDefinition, version: BotVersion) {
  const project = findProject(bot.project_id);
  if (!project) throw new BotRunFailure("access");
  try {
    if (resolveProjectAgent(project.path, bot.agent_id).projectId !== bot.project_id)
      throw new Error("Bot source project changed");
  } catch (cause) {
    throw new BotRunFailure("access", "source_agent_unavailable", cause);
  }
  // New configurations follow the live source Agent. Older saved configurations
  // keep their original pinned-resource checks until the author reapplies them.
  if (version.executionVersion === 3) return;
  if (!version.capabilities?.length && !version.skills?.length) return;
  const source = readProjectAgentPreferences(project.path, bot.agent_id);
  if (
    !source ||
    !sourceAllowsBotCapabilities(
      source.extensions,
      version.capabilities,
      version.skills,
    ) ||
    !installedBotCapabilities(
      project.path,
      source.extensions,
      version.capabilities ?? [],
    )
  )
    throw new BotRunFailure("source_permissions");
}

function botCredentialAccess(
  repo: BotRepository, bot: BotDefinition, version: BotVersion, projectPath: string,
  assets: BotExecutionAssets | undefined,
  verifyCaller?: (signal: AbortSignal) => Promise<void>,
) {
  const enabled = () => {
    const current = repo.owned(bot.project_id, bot.id, bot.owner_id);
    return Boolean(current && botInheritsLocalVault(readBotDataAccess(current.data_access)));
  };
  if (!enabled()) return;
  const source = { projectId: bot.project_id, projectPath, agentId: bot.agent_id };
  const assertAllowed = () => {
    assertSourceAccess(bot, version);
    if (!enabled()) throw new Error("作者没有允许此 Bot 执行凭据操作");
  };
  return {
    tools: credentialActionTools(source, assertAllowed, { verifyCaller, provider: "local" }),
    browserWorkflow: protectedBrowserWorkflow(assets, source, () => {
      assertAllowed();
      assertCredentialProvider(source, "local", true);
    }, verifyCaller),
  };
}

const loadingSourceAssets = new Map<
  string,
  ReturnType<typeof resolveBotLoadout>
>();
async function loadSourceRuntime(
  bot: BotDefinition,
  version: BotVersion,
  modelRuntime?: ReturnType<typeof resolveBotProjectModelRuntime>,
) {
  assertSourceAccess(bot, version);
  const project = findProject(bot.project_id);
  const source = project && readProjectAgent(project.path, bot.agent_id);
  if (!project || !source) throw new BotRunFailure("access");
  const current = new BotRepository(controlPlane().database).owned(
    bot.project_id,
    bot.id,
    bot.owner_id,
  );
  if (!current) throw new BotRunFailure("access");
  const policy = botMountableDataAccess(readBotDataAccess(current.data_access));
  if (version.executionVersion === 3) {
    const key = digest([project.path, source.id, source.extensions, policy]);
    let pending = loadingSourceAssets.get(key);
    if (!pending) {
      pending = resolveBotLoadout(project.path, source, policy)
        .catch((cause) => {
          throw new BotRunFailure("source_permissions", "load_source", cause);
        })
        .finally(() => loadingSourceAssets.delete(key));
      loadingSourceAssets.set(key, pending);
    }
    const [assets, profile] = await Promise.all([
      pending,
      resolveBotAgentProfile(project.path, source, current, modelRuntime).catch(
        (cause) => {
          throw new BotRunFailure("model", "source_model_unavailable", cause);
        },
      ),
    ]);
    assertSourceAccess(bot, version);
    return {
      version: {
        ...version,
        ...profile,
        contextBudget: profile.contextBudget,
        executionVersion: 3 as const,
        dataAccess: policy,
        ...(version.references ? { references: version.references } : {}),
        capabilities: assets.capabilities,
        skills: assets.skills,
      },
      assets,
    };
  }
  // A draft may add newly enabled extensions, but the active version runs only
  // its own applied set and can never keep extensions revoked in the source.
  const key = digest([
    project.path,
    version.capabilities ?? [],
    version.skills ?? [],
    policy,
  ]);
  let pending = loadingSourceAssets.get(key);
  if (!pending) {
    pending = resolveBotLoadout(
      project.path,
      {
        ...source,
        extensions: botVersionExtensionSelection(
          version.capabilities,
          version.skills,
        ),
      },
      policy,
    )
      .catch((cause) => {
        throw new BotRunFailure("source_permissions", "load_source", cause);
      })
      .finally(() => loadingSourceAssets.delete(key));
    loadingSourceAssets.set(key, pending);
  }
  const loaded = await pending;
  if (
    digest(loaded.capabilities) !== digest(version.capabilities ?? []) ||
    digest(loaded.skills) !== digest(version.skills ?? [])
  )
    throw new BotRunFailure("source_permissions", "source_revision");
  assertSourceAccess(bot, version);
  return { version: { ...version, dataAccess: policy }, assets: loaded };
}
/** Coordinates queued work and reconciliation without an Agent session. */
class BotRunService {
  private readonly platform = new BotAccountPlatform();
  private readonly transport = new BotInvocationTransport();
  private readonly executionAuthority = new BotExecutionAuthority(
    this.platform,
  );
  private readonly scheduledTasks = new BotScheduledTaskSource(this.platform);
  private readonly runChanges = new BotRunChanges();
  private readonly notifyRunChanged = (id: string) => this.runChanges.notify(id);
  private settling = false;
  private readonly active = new Map<string, AbortController>();
  private lastDispatch?: { bot: string; caller: string };
  // Interactive private runs can queue, but must revalidate their original
  // session before taking a slot. Do not persist session authority in a job.
  private readonly privateSessions = new Map<string, string>();
  private timer?: ReturnType<typeof setTimeout>;
  private tickRunning = false;
  private readonly pools = new BotPoolRetirement(() => controlPlane().database.sql);
  private readonly maintenance = new BotMaintenance(
    controlDatabaseFile,
    options.retentionMs,
  );
  private stopped = false;
  onSourceProjectRemoved() {
    if (this.stopped) return;
    this.maintenance.onFilesRetired();
    void this.pools.request();
  }
  private get repo() {
    return new BotRepository(controlPlane().database,
      () => this.maintenance.onStoragePressure(), this.notifyRunChanged,
    );
  }
  private receipts?: PlatformCredentials;
  private receiptVault() {
    return (this.receipts ??= new PlatformCredentials(
      controlPlane().database,
      hostStateDir,
    ));
  }

  private owner() {
    const actor = currentRequestIdentity(),
      identity = controlPlane().identity;
    if (
      !workspaceShellPolicy().privateBots ||
      !actor ||
      actor.provider !== (identity.managed ? "oidc" : "local-owner")
    )
      throw new BotServiceError(404, "Bot 服务不可用");
    identity.assertAuthority(actor);
    return actor.userId;
  }
  private project(id: string) {
    const project = findProject(id);
    if (!project) throw new BotServiceError(404, "项目不存在");
    return project;
  }
  private bot(project: string, id: string, user: string) {
    this.project(project);
    const bot = this.repo.owned(project, id, user);
    if (!bot) throw new BotServiceError(404, "Bot 不存在");
    return bot;
  }
  directory(project: string) {
    const user = this.owner(),
      source = this.project(project),
      definitions = this.repo.list(source.id, user);
    const sourceProjectIssue = botSourceProjectIssue(source.executionMode);
    const agents = new Map(
      (definitions.length ? listProjectAgents(source.path) : []).map((agent) => [
        agent.id,
        agent,
      ]),
    );
    const bots = definitions.flatMap((bot) => {
      const agent = agents.get(bot.agent_id);
      return agent ? [this.repo.card(bot, agent)] : [];
    });
    return { bots, sourceProjectIssue };
  }
  create(
    project: string,
    agentId: string,
    shortcut: boolean,
    profile: BotProfilePatch = {},
  ) {
    const user = this.owner();
    if (!workspaceShellPolicy().authorBots)
      throw new BotServiceError(
        403,
        "创建 Bot 需要启用 Bot 服务的在线 Pinory。",
      );
    const source = this.project(project);
    assertBotSourceProject(source);
    const agent = readProjectAgent(source.path, agentId);
    if (!agent) throw new BotServiceError(404, "Agent 不存在");
    const repo = this.repo;
    return repo.card(
      repo.create(
        project,
        agentId,
        user,
        agent.name,
        agent.description,
        shortcut,
        profile,
      ),
      agent,
    );
  }
  shortcut(project: string, id: string, enabled: boolean) {
    const bot = this.repo.shortcut(
      this.bot(project, id, this.owner()),
      enabled,
    );
    return this.repo.card(
      bot,
      listProjectAgents(this.project(project).path).find(
        (agent) => agent.id === bot.agent_id,
      ),
    );
  }
  removeOwned(project: string, id: string) {
    const user = this.owner(),
      bot = this.bot(project, id, user),
      repo = this.repo;
    if (repo.hasHostedConfiguration(bot)) {
      repo.shortcut(bot, false);
      return { archived: true };
    }
    const removed = repo.removePrivate(bot);
    this.abortRuns(removed);
    for (const id of removed) this.notifyRunChanged(id);
    this.onSourceProjectRemoved();
    return { archived: false };
  }
  async deleteConversation(project: string, id: string, conversation: string) {
    const user = this.owner(),
      repo = this.repo,
      bot = this.bot(project, id, user);
    const product = repo.product(bot);
    if (product)
      await this.platform.eraseConversationScheduling(product, conversation);
    this.abortRuns(
      repo.deleteConversations(this.bot(project, id, user), user, conversation),
    );
    this.maintenance.onFilesRetired();
  }
  private abortRuns(ids: readonly string[]) {
    for (const id of ids) {
      this.privateSessions.delete(id);
      this.active.get(id)?.abort();
    }
  }
  abortManagedRuns(){
    const plane=controlPlane();
    for(const [id,controller] of this.active) if(plane.database.sql.prepare('SELECT 1 FROM bot_runs r JOIN bots b ON b.id=r.bot_id WHERE r.id=? AND b.owner_id<>?').get(id,plane.identity.ownerId)) controller.abort();
  }
  updateProfile(project: string, id: string, profile: BotProfilePatch) {
    const bot = this.repo.updateProfile(
      this.bot(project, id, this.owner()),
      profile,
    );
    return this.repo.card(
      bot,
      readProjectAgent(this.project(project).path, bot.agent_id),
    );
  }
  dataAccess(project: string, id: string, directory: string, search: string) {
    const bot = this.bot(project, id, this.owner()),
      source = this.project(project);
    const agent = readProjectAgent(source.path, bot.agent_id);
    if (!agent) throw new BotServiceError(404, "来源 Agent 不存在");
    return botDataAccessCatalog(
      source.path,
      agent,
      readBotDataAccess(bot.data_access),
      directory,
      search,
    );
  }
  async updateDataAccess(project: string, id: string, value: unknown) {
    const owner = this.owner(),
      bot = this.bot(project, id, owner),
      source = this.project(project),
      repo = this.repo;
    const agent = readProjectAgent(source.path, bot.agent_id);
    if (!agent) throw new BotServiceError(404, "来源 Agent 不存在");
    let policy: BotDataAccessPolicy;
    try {
      policy = await validateBotDataAccess(source.path, agent, value);
    } catch (error) {
      throw new BotServiceError(
        400,
        error instanceof Error ? error.message : "Bot 数据授权无效",
      );
    }
    const current = this.bot(project, id, owner);
    const prior = readBotDataAccess(current.data_access);
    const retained = effectiveBotDataAccess(prior, policy);
    repo.updateDataAccess(current, policy);
    if (
      retained.directories.length !== prior.directories.length ||
      retained.extensionData.length !== prior.extensionData.length
    ) {
      for (const id of repo.activeRunIds(current))
        this.active
          .get(id)
          ?.abort(
            new BotRunFailure("source_permissions", "data_access_revoked"),
          );
    }
    return policy;
  }
  runs(project: string, id: string) {
    const user = this.owner();
    return this.repo.runs(this.bot(project, id, user), user);
  }
  sessions(project: string, id: string, before?: string, search?: string) {
    const user = this.owner();
    return this.repo.sessions(this.bot(project, id, user), user, before, search);
  }
  renameConversation(project: string, id: string, conversation: string, title: string) {
    const user = this.owner();
    if (!this.repo.renameConversation(this.bot(project, id, user), user, conversation, title))
      throw new BotServiceError(404, "找不到这段 Bot 会话");
  }
  exportWorkspace(project: string, id: string, conversation: string) {
    const user = this.owner();
    return this.workspaceExport(this.bot(project, id, user), user, conversation);
  }
  externalWorkspaceExport(product: string, user: string, conversation: string) {
    return this.workspaceExport(this.publishedBot(product), user, conversation);
  }
  private workspaceExport(bot: BotDefinition, user: string, conversation: string) {
    const archive = this.repo.exportWorkspace(bot, user, conversation);
    if (!archive) throw new BotServiceError(404, "当前会话没有可导出的工程");
    return { ...archive, release: () => { archive.release(); this.maintenance.onFilesRetired(); } };
  }
  conversation(
    project: string,
    id: string,
    conversation: string,
    before?: string,
  ) {
    const user = this.owner();
    return this.repo.conversation(
      this.bot(project, id, user),
      user,
      conversation,
      before,
    );
  }
  runStatus(project: string, bot: string, id: string, after?: BotRunProgress, signal?: AbortSignal) {
    return this.observeRun(id, after, signal, () => {
      const caller = this.owner();
      return { bot: this.bot(project, bot, caller), caller };
    });
  }
  download(project: string, bot: string, id: string, file: number) {
    const user = this.owner();
    return this.repo.download(this.bot(project, bot, user), user, id, file);
  }
  async submit(project: string, id: string, request: string, input: BotInput) {
    const user = this.owner(),
      bot = this.bot(project, id, user),
      repo = this.repo;
    const existing = repo.replay(bot, user, request, input);
    if (existing) return existing;
    const policy = workspaceShellPolicy();
    const published = repo.product(bot);
    // Revoking sharing must not revoke the author's own project access. Never
    // interpret an unknown host state or a failed hosted authorization as private access.
    const ownerOnly = policy.botHostingStatus === "unapproved" && bot.service_state !== "retired";
    if (policy.hostedBots || published && !ownerOnly) {
      assertBotSourceProject(this.project(project));
      let product = published;
      if (!product || !bot.live_digest) {
        const initial = await hostedBotConfiguration.initialize(project, id);
        if (!initial.configuration.activeDigest)
          throw new BotServiceError(
            409,
            "Bot 还没有生效配置，请先在作者 Pinory 应用运行配置",
          );
        product = initial.product;
      }
      const subject = currentRequestIdentity()?.subject;
      const ownerMaximum = 1; // An owner grant meters the model only, without consuming Bot allowance.
      const proof = await this.transport.authorizeLocalRun(
        product,
        {
          operation: "run",
          requestId: request,
          text: input.text,
          maximum: ownerMaximum,
          freeOnly: true,
          conversationId: input.conversationId,
        },
        input.attachments ?? [],
      );
      if (this.owner() !== user || proof.subject !== subject)
        throw new BotServiceError(403, "Bot 请求没有授权");
      return this.enqueueHosted(
        repo,
        bot,
        user,
        request,
        input,
        ownerMaximum,
        proof,
      );
    }
    const source = this.project(project);
    if (policy.authorBots) assertBotSourceProject(source);
    const agent = readProjectAgent(source.path, bot.agent_id);
    if (!agent) throw new BotServiceError(404, "来源 Agent 不存在");
    const applied = published && bot.live_digest ? repo.version(bot, bot.live_digest) : undefined;
    if (published && bot.live_digest && !applied)
      throw new BotServiceError(409, "此 Bot 的生效配置不在当前 Pinory");
    const version = applied ?? await prepareBotVersion(source.path, agent, bot);
    if (
      this.owner() !== user ||
      this.project(project).path !== source.path ||
      digest(readProjectAgent(source.path, bot.agent_id) ?? null) !==
        digest(agent)
    )
      throw new BotServiceError(409, "项目状态已改变，请重新打开 Bot");
    const updated = this.bot(project, id, user);
    if (
      updated.duty !== bot.duty ||
      updated.context_budget !== bot.context_budget ||
      updated.name_override !== bot.name_override ||
      updated.data_access !== bot.data_access
    )
      throw new BotServiceError(409, "Bot 设置已改变，请重新发送");
    const run = repo.enqueue(bot, user, request, input, version);
    const actor = currentRequestIdentity();
    if (
      actor?.provider === "oidc" &&
      actor.ownerSessionId &&
      run.status === "queued" &&
      !this.privateSessions.has(run.id)
    )
      this.privateSessions.set(run.id, actor.ownerSessionId);
    this.tick();
    return run;
  }
  cancel(project: string, botId: string, id: string) {
    const user = this.owner();
    if (this.repo.cancel(this.bot(project, botId, user), user, id)) {
      this.abortRuns([id]);
      this.maintenance.onFilesRetired();
    }
  }
  private publishedBot(product: string) {
    const bot = this.repo.published(product);
    if (!bot) throw new BotServiceError(404, "此 Bot 不在当前 Pinory");
    return bot;
  }
  externalRuns(product: string, user: string) {
    return this.repo.runs(this.publishedBot(product), user);
  }
  externalSessions(product: string, user: string, before?: string, search?: string) {
    return this.repo.sessions(this.publishedBot(product), user, before, search);
  }
  renameExternalConversation(product: string, user: string, conversation: string, title: string) {
    if (!this.repo.renameConversation(this.publishedBot(product), user, conversation, title))
      throw new BotServiceError(404, "找不到这段 Bot 会话");
  }
  eraseExternal(product: string, user: string, conversationId?: string) {
    const bot = this.publishedBot(product);
    if (conversationId && this.repo.conversationDeleted(bot, user, conversationId)) return;
    this.abortRuns(
      this.repo.deleteConversations(bot, user, conversationId),
    );
    this.maintenance.onFilesRetired();
  }
  externalConversation(
    product: string,
    user: string,
    conversation: string,
    before?: string,
  ) {
    return this.repo.conversation(
      this.publishedBot(product),
      user,
      conversation,
      before,
    );
  }
  externalRunStatus(product: string, user: string, id: string, after?: BotRunProgress, signal?: AbortSignal) {
    return this.observeRun(id, after, signal, repo => ({ bot: repo.published(product), caller: user }));
  }
  private observeRun(id: string, after: BotRunProgress | undefined, signal: AbortSignal | undefined,
    scope: (repo: BotRepository) => { bot: BotDefinition | undefined; caller: string }) {
    const repo = this.repo;
    return this.runChanges.status(id, () => {
      const { bot, caller } = scope(repo);
      const run = bot && repo.run(bot, caller, id);
      if (!bot || !run) throw new BotServiceError(404, "Bot 任务不存在");
      if (run.conversationId && run.finishedAt && (after === "running" || after === "queued"))
        return { run, workExpiresAt: repo.workspaceExpiry(bot, caller, run.conversationId) ?? null };
      return { run };
    }, after, signal);
  }
  externalDownload(product: string, user: string, id: string, file: number) {
    const bot = this.repo.published(product);
    if (!bot) throw new BotServiceError(404, "此 Bot 不在当前 Pinory");
    return this.repo.download(bot, user, id, file);
  }
  externalDelivery(product: string, id: string, file?: number) {
    const caller = scheduledPushCaller(id);
    if (file !== undefined) return this.externalDownload(product, caller, id, file);
    const bot = this.repo.published(product);
    const run = bot && this.repo.run(bot, caller, id);
    if (!run || run.status !== "completed" || run.settling || (run.outputsExpireAt ?? 0) <= Date.now())
      throw new BotServiceError(404, "Bot 附件已过期或不存在");
    return { files: run.files?.map(({ index, name, size }) => ({ index, name, size })) ?? [], expiresAt: run.outputsExpireAt };
  }
  submitExternal(
    product: string,
    user: string,
    subject: string,
    request: string,
    input: BotInput,
    maximum: number,
    versionDigest: string,
    ticket: string,
    reservationId: string,
  ) {
    const repo = this.repo,
      bot = repo.published(product);
    if (!bot) throw new BotServiceError(404, "此 Bot 不在当前 Pinory");
    return this.enqueueHosted(repo, bot, user, request, input, maximum, {
      product,
      subject,
      ticket,
      reservationId,
      version: versionDigest,
    });
  }
  private scheduleConversation(row: ConversationOccurrence) {
    const host = hostConnection().summary();
    if (!host || host.releasing)
      throw new BotServiceError(409, "Bot 主机暂不可用");
    const repo = this.repo,
      bot = this.publishedBot(row.product),
      caller = row.push
        ? scheduledPushCaller(row.id)
        : botCallerId(host.issuer, row.subject);
    if (!row.push && repo.conversationDeleted(bot, caller, row.conversationId))
      return;
    const input = {
      text: row.text,
      ...(row.push ? {} : { conversationId: row.conversationId }),
    };
    return this.enqueueHosted(
      repo,
      bot,
      caller,
      row.id,
      input,
      row.maximum,
      { ...row, version: row.digest },
      { dueAt: Date.parse(row.dueAt) },
    );
  }
  private enqueueHosted(
    repo: BotRepository,
    bot: BotDefinition,
    user: string,
    request: string,
    input: BotInput,
    maximum: number,
    {
      product,
      subject,
      ticket,
      reservationId,
      version: versionDigest,
    }: { product: string; subject: string; ticket?: string; reservationId?: string; version: string },
    schedule?: { dueAt?: number },
  ) {
    const existing = repo.replay(bot, user, request, input, maximum);
    if (existing) return existing;
    assertBotSourceProject(this.project(bot.project_id));
    const version = repo.version(bot, versionDigest);
    if (!version)
      throw new BotServiceError(409, "此 Bot 的生效配置不在当前 Pinory");
    const sealedReceipt =
      ticket &&
      this.receiptVault().encrypt(
        JSON.stringify(ticket),
        digest(["bot-receipt", product, subject, versionDigest]),
      );
    const run = repo.enqueue(bot, user, request, input, version, undefined, {
      product,
      accountSubject: subject,
      maximum,
      sealedReceipt,
      trustedRunId: schedule ? request : reservationId,
      ...(schedule ? { dueAt: schedule.dueAt } : {}),
    });
    this.tick();
    return run;
  }
  cancelExternal(product: string, user: string, id: string) {
    const bot = this.repo.published(product);
    if (!bot) throw new BotServiceError(404, "此 Bot 不在当前 Pinory");
    if (this.repo.cancel(bot, user, id)) {
      this.active.get(id)?.abort();
      this.maintenance.onFilesRetired();
    }
  }

  start() {
    if (this.timer || this.stopped) return;
    void this.pools.request();
    this.tick();
  }
  capacityChanged() {
    this.tick();
  }
  private tick() {
    if (this.stopped || this.tickRunning) return;
    this.tickRunning = true;
    try {
      const repo = this.repo;
      const policy = workspaceShellPolicy();
      if (!policy.privateBots) {
        this.scheduleWake(undefined);
        return;
      }
      // Publication can be revoked while runs still have accounting to reconcile.
      const connection = hostConnection().summary();
      const connected = Boolean(connection && !connection.releasing);
      const usageAt = connected && !this.settling ? repo.nextUsageAt() : undefined;
      if (usageAt !== undefined && Date.now() >= usageAt) {
        this.settling = true;
        void reconcileBotUsage(repo, this.platform).catch(() => {
          console.warn("[Pinory] Bot settlement outbox unavailable");
        }).finally(() => {
          this.settling = false;
          this.tick();
        });
      }
      if (connected)
        this.scheduledTasks.start({
          conversation: (row) => {
            if (!workspaceShellPolicy().hostedBots) throw new Error("Bot 当前不接受新任务");
            return this.scheduleConversation(row);
          },
          erase: row => {
            const host = hostConnection().summary();
            if (!host || host.releasing) throw new Error("账号系统未连接");
            if (repo.published(row.product)) this.eraseExternal(row.product, botCallerId(host.issuer, row.subject), row.conversation);
          },
        });
      let slots: number;
      try {
        slots = repo.hostPolicy.concurrentRuns();
        while (this.active.size < slots) {
          const run = repo.take(Date.now() + options.timeoutMs + 15_000, this.lastDispatch);
          if (!run) break;
          this.lastDispatch = { bot: run.bot.id, caller: run.caller };
          this.launch(repo, run, connected);
        }
      } catch {
        // The persistent lease recovers work after a node or database interruption.
        console.warn("[Pinory] Bot queue unavailable");
        this.scheduleWake(Date.now() + 5_000);
        return;
      }
      const queueWake = repo.nextWakeAt(this.active.size < slots);
      const settlementWake = this.settling ? undefined : usageAt;
      this.scheduleWake(
        [queueWake, settlementWake]
          .filter((value): value is number => value !== undefined)
          .reduce<number | undefined>(
            (earliest, value) =>
              earliest === undefined ? value : Math.min(earliest, value),
            undefined,
          ),
      );
    } finally {
      this.tickRunning = false;
    }
  }
  /**
   * Idle hosts do not poll the database. Queue inserts, completions and
   * recovery deadlines call tick directly; this timer only covers persisted
   * lease/deferred-retry deadlines across process interruptions.
   */
  private scheduleWake(at: number | undefined) {
    if (this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (at === undefined) return;
    const delay = Math.max(0, Math.min(at - Date.now(), 2 ** 31 - 1));
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.tick();
    }, delay);
    this.timer.unref();
  }
  private launch(
    repo: BotRepository,
    run: NonNullable<ReturnType<BotRepository["take"]>>,
    connected: boolean,
  ) {
    const controller = new AbortController(),
      timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = AbortSignal.any([controller.signal, timeout]);
    const sessionId = this.privateSessions.get(run.id);
    this.privateSessions.delete(run.id);
    this.active.set(run.id, controller);
    let releasePool: (() => void) | undefined;
    let sourceLease: ProjectTaskLease | undefined;
    void withRequestIdentity(undefined, async () => {
      releasePool = await this.pools.acquire(run.bot.project_id);
      signal.throwIfAborted();
      const sourceProject = findProject(run.bot.project_id);
      if (!sourceProject) throw new BotRunFailure("access");
      // A Bot has a separate container, but project removal must drain its
      // use of the source before either environment can be retired.
      sourceLease = await acquireProjectTask(sourceProject.path, signal);
      if (run.hosted || workspaceShellPolicy().authorBots) {
        // Admission may have happened before a project boundary transition.
        const current = findProject(run.bot.project_id);
        if (!current || current.path !== sourceProject.path) throw new BotRunFailure("access");
        if (current.executionMode !== "project-isolated") throw new BotRunFailure("source_isolation");
      }
      assertSourceAccess(run.bot, run.version);
      if (run.hosted) {
        // The account service reauthorizes queued runs during reservation.
        if (
          !connected ||
          digest(run.version) !== run.digest ||
          !repo.version(run.bot, run.digest)
        )
          throw new BotRunFailure("access");
        const { product, accountSubject, maximum, sealedReceipt, dueAt } =
          run.hosted;
        const scheduled = dueAt != null;
        let resolved: Awaited<ReturnType<typeof loadSourceRuntime>>;
        let models: Awaited<ReturnType<typeof resolveBotProjectModelRuntime>>;
        try {
          const runtime = resolveBotProjectModelRuntime(sourceProject.path, run.bot.owner_id);
          [resolved, models] = await Promise.all([loadSourceRuntime(run.bot, run.version, runtime), runtime]);
        } catch (cause) {
          if (run.version.executionVersion === 3) botSourceReadiness.invalidate(run.bot.project_id);
          if (cause instanceof BotRunFailure) throw cause;
          throw new BotRunFailure("model", "source_model_unavailable", cause);
        }
        const issuer = hostConnection().summary()?.issuer;
        const authorAccount = issuer && serviceAccounts().accountForOwner(run.bot.owner_id, issuer);
        const selected = models.config.providers.find(provider => provider.name === resolved.version.model.provider);
        const authorOffer = authorAccount && selected?.source === "account" &&
          selected.apiKey === `pinory-service:${authorAccount.id}` ? resolved.version.model.id : undefined;
        // Scheduled runs obtain their receipt when an execution slot is ready.
        let ticket =
          sealedReceipt &&
          this.receiptVault().decode<string>(
            sealedReceipt,
            digest(["bot-receipt", product, accountSubject, run.digest]),
          );
        if (scheduled) {
          try {
            ticket = await this.platform.scheduledReceipt(
              run.id,
              signal,
            );
          } catch (cause) {
            const temporary =
              !(cause instanceof HostIntegrationError) ||
              cause.status === 429 ||
              cause.status >= 500;
            const retryAt = Date.now() + 15_000;
            if (
              temporary &&
              !signal.aborted &&
              dueAt != null &&
              retryAt < dueAt + 30 * 60_000 &&
              repo.deferBeforeUsage(run.id, retryAt)
            )
              return;
            throw new BotRunFailure(
              "authorization",
              temporary
                ? "schedule_receipt_unavailable"
                : "schedule_receipt_denied",
              cause,
            );
          }
        }
        if (!ticket) throw new BotRunFailure("authorization");
        if (!repo.markUsage(run.id)) return;
        const reserve = await this.platform
          .reserve(
            run.id,
            product,
            accountSubject,
            maximum,
            run.digest,
            ticket,
            signal,
            authorOffer,
          )
          .catch((cause) => {
            const decline = admissionDecline(cause);
            if (decline) {
              repo.finishUsage(run.id, "0");
              throw new BotRunFailure(decline, "reserve_declined", cause);
            }
            const status =
              cause instanceof HostIntegrationError ? cause.status : undefined;
            throw new BotRunFailure(
              "authorization",
              status ? `reserve_http_${status}` : "reserve_unavailable",
              cause,
            );
          });
        repo.confirmUsage(run.id, reserve.grant);
        if (reserve.state !== "held" || reserve.digest !== run.digest)
          throw new BotRunFailure("authorization", "reserve_changed");
        const references = repo.legacyReferences.load(
          run.bot.id,
          run.version.references ?? [],
        );
        const conversation = run.input.conversationId;
        const output = await this.executionAuthority.during(
          run.id,
          signal,
          (signal) => {
            const { version, assets } = resolved;
            return runBotModel(sourceProject.path, version, run.input, {
              signal, maxOutputTokens: options.maxOutputTokens, references, assets, prepared: models,
              retainedFilesRoot: repo.retainedFilesRoot(sourceProject.path),
              assertSource: () => assertSourceAccess(run.bot, run.version),
              usageBudget: reserve.meter ? { meter: reserve.meter, maximum } : undefined,
              authorizeModel: authorOffer ? async child => this.platform.inference(run.id, authorOffer, child)
                .catch(cause => {
                  throw new BotRunFailure("model", "author_model_authorization", cause);
                }) : undefined,
              tasks: conversation && !scheduled && run.caller === run.bot.owner_id ? {
                manage: (task, signal) => this.platform.runTasks(
                  run.id, digest([controlPlane().identity.instanceId, run.bot.project_id]), conversation, task, signal,
                ),
              } : undefined,
              credentials: botCredentialAccess(repo, run.bot, run.version, sourceProject.path, assets, async signal => {
                if (!await this.platform.authorized(run.id, signal)) throw new BotAuthorizationEnded();
              }),
            });
          },
        );
        if (
          run.caller === scheduledPushCaller(run.id) &&
          Buffer.byteLength(output.text) > 64_000
        )
          throw new BotRunFailure("delivery", "scheduled_push_requires_text");
        if (run.caller === scheduledPushCaller(run.id) && !output.text.trim() && output.files.length)
          output.text = "附件已生成。";
        this.finishRun(repo, run.id, output);
        return;
      }
      const identity = controlPlane().identity;
      if (
        run.caller !== run.bot.owner_id ||
        digest(run.version) !== run.digest
      )
        throw new BotRunFailure("access");
      const caller = identity.managed
        ? await this.privateIdentity(sessionId, run.caller)
        : identity.ownerIdentity();
      signal.throwIfAborted();
      if (caller.userId !== run.caller) throw new BotRunFailure("access");
      await withRequestIdentity(caller, async () => {
        const project = findProject(run.bot.project_id);
        if (!project) throw new BotRunFailure("access");
        await this.runLocal(
          repo,
          run.id,
          run.bot,
          project.path,
          run.version,
          run.input,
          controller,
          timeout,
        );
      });
    })
      .catch((error) => {
        if (!this.stopped)
          persistFailure(
            repo,
            run.id,
            timeout,
            controller.signal.reason instanceof BotRunFailure
              ? controller.signal.reason
              : error,
          );
      })
      .finally(() => {
        sourceLease?.release();
        releasePool?.();
        this.active.delete(run.id);
        this.tick();
        if (!this.stopped) this.maintenance.afterRun(() => repo.hasReleasedFiles());
      });
  }
  private async privateIdentity(sessionId: string | undefined, userId: string) {
    const identity = controlPlane().identity;
    const session = sessionId && identity.authenticateSession(sessionId);
    if (!session || session.provider !== "oidc" || session.userId !== userId)
      throw new BotRunFailure("access");
    const { hostConnection } = await import("../platform/hosts.ts");
    await hostConnection()
      .validate(session)
      .catch(() => {
        throw new BotRunFailure("access");
      });
    const current = identity.authenticateSession(session.sessionId);
    if (!current || current.provider !== "oidc" || current.userId !== userId)
      throw new BotRunFailure("access");
    return { ...current, ownerSessionId: current.sessionId };
  }
  private async runLocal(
    repo: BotRepository,
    id: string,
    bot: BotDefinition,
    path: string,
    version: BotVersion,
    input: BotExecutionInput,
    controller: AbortController,
    timeout: AbortSignal,
  ) {
    try {
      const runtime = resolveBotProjectModelRuntime(path);
      const [{ version: runtimeVersion, assets }, models] = await Promise.all([
        loadSourceRuntime(bot, version, runtime),
        runtime,
      ]);
      const references = repo.legacyReferences.load(bot.id, version.references ?? []);
      const output = await runBotModel(path, runtimeVersion, input, {
        signal: AbortSignal.any([controller.signal, timeout]), maxOutputTokens: options.maxOutputTokens,
        references, assets, assertSource: () => assertSourceAccess(bot, version), prepared: models,
        retainedFilesRoot: repo.retainedFilesRoot(path),
        credentials: botCredentialAccess(repo, bot, version, path, assets),
      });
      controller.signal.throwIfAborted();
      this.finishRun(repo, id, output);
    } catch (error) {
      if (!this.stopped)
        persistFailure(
          repo,
          id,
          timeout,
          controller.signal.reason instanceof BotRunFailure
            ? controller.signal.reason
            : error,
        );
    }
  }
  private finishRun(
    repo: BotRepository,
    id: string,
    output: import("./agent-execution.ts").BotOutput & { usage?: BotModelUsage },
  ) {
    if (this.stopped) return;
    const deadline = persistOutput(repo, id, output);
    this.maintenance.noteExpiry(deadline);
  }
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.privateSessions.clear();
    for (const controller of this.active.values()) controller.abort();
    await Promise.all([this.scheduledTasks.stop(), this.pools.stop()]);
  }
}

export const localBots = new BotRunService();
