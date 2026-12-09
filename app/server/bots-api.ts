import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { localBots } from "../core/bots/service.ts";
import { HttpError, readJsonBody, sendJson } from "./http.ts";
import { HostedBotPublication } from "../core/bots/publication.ts";
import { hostedBotConfiguration } from "../core/bots/configuration.ts";
import { BotRunFailure, BotServiceError, BotSourceModelError } from "../core/bots/failure.ts";
import { BotAccountPlatform, productRef } from "../core/bots/account-platform.ts";
import { botDispatch, BotInvocationTransport } from "../core/bots/invocation.ts";
import { saveBotOutput, withSavedBotOutputs } from "../core/bots/project-outputs.ts";
import { findProject } from "../core/project-store.ts";
import { forwardBotFile, readBotFile, readBotRequest, sendBotFile } from "../core/bots/wire.ts";
import { prepareBotChatMessage } from "../core/bots/project-attachments.ts";
import { BotHostPolicy } from "../core/bots/host-policy.ts";
import { currentRequestIdentity } from "../core/request-identity.ts";
import { controlPlane } from "../core/control-plane/index.ts";
import { assertSameOrigin } from "./web-host-policy.ts";
import { relayBotEditionEvents } from "./bot-edition-events.ts";
import { botRunWaitHeader } from "../core/bots/run-changes.ts";
import { maxBotArchiveBytes, sendBotWorkspace } from "../core/bots/workspace-export.ts";
import { maxBotContextBudget, maxBotDescriptionLength, maxBotFileCount, maxBotNameLength, minBotContextBudget, maxBotOutputRetentionDays, maxBotRetainedMiB,
  parseBotRunProgress, type BotConversationPage, type BotDeliveryFiles, type BotRunStatusResponse, type BotSessionPage } from "../shared/bots.ts";

const identity = z.uuid();
const name = z.string().trim().max(maxBotNameLength);
const presentation = z.strictObject({ name: name.optional(), description: z.string().trim().max(maxBotDescriptionLength).optional() });
const profile = presentation.extend({ contextBudget: z.number().int().min(minBotContextBudget).max(maxBotContextBudget).nullable().optional(),
  outputRetentionDays: z.number().int().min(1).max(maxBotOutputRetentionDays).optional(),
  retainedMiB: z.number().int().min(1).max(maxBotRetainedMiB).nullable().optional(),
  retainHistory: z.boolean().optional() });
const create = profile.extend({ agentId: identity, shortcut: z.boolean().default(true) });
const submit = z.strictObject({ requestId: identity, text: z.string().trim().min(1).max(40_000) });
const chatSubmit = submit.extend({ conversationId: identity.optional(), projectFiles: z.array(z.string().min(1).max(4096)).max(maxBotFileCount).default([]) });
const shortcut = z.strictObject({ shortcut: z.boolean() });
const rename = z.strictObject({ name });
const conversationTitle = z.strictObject({ title: z.string().trim().min(1).max(120) });
const publication = new HostedBotPublication();
const accounts = new BotAccountPlatform();
const invocation = new BotInvocationTransport();
const maximum = z.number().int().min(1).max(1e12);
const fileIndex = z.coerce.number().int().min(0).max(31);
async function serveExternalBotOutput(request: IncomingMessage, response: ServerResponse, project: string | null,
  product: string, deliveryId: string, download: () => Promise<Response>) {
  const assertVisible = () => accounts.assertVisible(product);
  assertVisible();
  if (request.method === "POST") {
    assertSameOrigin(request);
    if (!project || !findProject(project)) throw new HttpError(404, "请选择有访问权的项目");
    sendJson(response, 200, await saveBotOutput(project, deliveryId, await readBotFile(await download()), assertVisible));
  } else await forwardBotFile(await download(), response, assertVisible);
}
const readQuery = (url: URL) => ({
  operation: "read" as const,
  ...(url.searchParams.get("view") === "conversations" ? { view: "conversations" as const } : {}),
  ...(url.searchParams.has("conversationId") ? { conversationId: identity.parse(url.searchParams.get("conversationId")) } : {}),
  ...(url.searchParams.has("before") ? { before: identity.parse(url.searchParams.get("before")) } : {}),
  ...(url.searchParams.get("view") === "conversations" && url.searchParams.has("search")
    ? { search: z.string().trim().min(1).max(100).parse(url.searchParams.get("search")) } : {}),
});
const readTask = (request: IncomingMessage, allowAttachments = true) => readBotRequest(request, allowAttachments).catch(error => {
  if (error instanceof HttpError) throw error;
  throw new HttpError(400, "Bot 参数或附件无效");
});

// Parsed uploads and project-file snapshots may each hold up to 8 MiB.
// Bound this work before reading the request, independently of execution slots.
// Reads, downloads and cancellations never need a submission slot.
const preparingSubmissions = { local: 0, inbound: 0 };
const maxPreparingSubmissions = 8;
async function withBotSubmission<T>(direction: keyof typeof preparingSubmissions, submit: () => Promise<T>): Promise<T> {
  // A locally forwarded call can land on this same server.
  if (preparingSubmissions[direction] >= maxPreparingSubmissions)
    throw new BotServiceError(429, "Bot 消息提交繁忙，请稍后再试");
  preparingSubmissions[direction]++;
  try { return await submit(); }
  finally { preparingSubmissions[direction]--; }
}

async function sendRunStatus(response: ServerResponse, read: (signal: AbortSignal) => Promise<BotRunStatusResponse>,
  project: string | null = null) {
  const disconnected = new AbortController();
  const close = () => disconnected.abort();
  response.once("close", close);
  try {
    if (response.destroyed) return;
    const value = await read(disconnected.signal);
    if (!disconnected.signal.aborted) sendJson(response, 200,
      { ...value, run: withSavedBotOutputs(project, [value.run])[0] }, { "Cache-Control": "no-store" });
  } catch (error) {
    if (!disconnected.signal.aborted) throw error;
  } finally {
    response.off("close", close);
  }
}

export async function handleBotInvocation(request: IncomingMessage, response: ServerResponse, url: URL) {
  if (!url.pathname.startsWith("/api/bot-invocation/") || !/^\/api\/bot-invocation\/[^/]+$/.test(url.pathname)) return false;
  if (request.method !== "POST" || request.headers.origin != null || !request.headers.authorization)
    throw new HttpError(403, "Bot 请求没有授权");
  const proof = await invocation.authenticate(url.pathname, request.headers.authorization)
    .catch(() => { throw new HttpError(403, "Bot 请求没有授权"); });
  const { product, user, subject, version, ticket, reservationId } = proof;
  const handle = async () => {
    const { command: body, files } = await readTask(request, proof.operation === "run");
    const command = botDispatch.safeParse(body);
    if (!command.success) throw new HttpError(400, "Bot 参数无效");
    try { proof.assert(command.data, files); } catch { throw new HttpError(403, "Bot 请求没有授权"); }
    const task = command.data;
    for (const id of proof.erasures) localBots.eraseExternal(product, user, id);
    const headers = { "Cache-Control": "no-store" };
    if (task.operation === "read") sendJson(response, 200,
      task.view === "conversations" ? localBots.externalSessions(product, user, task.before, task.search)
        : task.conversationId ? localBots.externalConversation(product, user, task.conversationId, task.before)
          : { runs: localBots.externalRuns(product, user) }, headers);
    else if (task.operation === "erase") {
      localBots.eraseExternal(product, user, task.conversationId); sendJson(response, 200, { ok: true }, headers);
    } else if (task.operation === "rename") {
      localBots.renameExternalConversation(product, user, task.conversationId, task.title);
      sendJson(response, 200, { ok: true }, headers);
    } else if (task.operation === "workspace-export") {
      await sendBotWorkspace(response, localBots.externalWorkspaceExport(product, user, task.conversationId));
    } else if (task.operation === "status") {
      const after = parseBotRunProgress(request.headers[botRunWaitHeader]);
      await sendRunStatus(response, signal => localBots.externalRunStatus(product, user, task.runId, after, signal));
    }
    else if (task.operation === "cancel") {
      localBots.cancelExternal(product, user, task.runId); sendJson(response, 200, { ok: true }, headers);
    } else if (task.operation === "download") {
      const file = localBots.externalDownload(product, user, task.runId, task.file);
      if (!file) throw new BotServiceError(404, "Bot 文件已过期或不存在");
      sendBotFile(response, file);
    } else if (task.operation === "delivery") {
      const result = localBots.externalDelivery(product, task.deliveryId, task.file);
      if (!result) throw new BotServiceError(404, "Bot 附件已过期或不存在");
      if ("content" in result) sendBotFile(response, result);
      else sendJson(response, 200, result, headers);
    } else sendJson(response, 202, { run: localBots.submitExternal(product, user, subject, task.requestId,
      { text: task.text, attachments: files, conversationId: task.conversationId }, task.maximum, version, ticket, reservationId) }, headers);
  };
  try {
    if (proof.operation === "run") await withBotSubmission("inbound", handle);
    else await handle();
  } catch (err) {
    if (!(err instanceof BotServiceError) || response.headersSent) throw err;
    sendJson(response, err.status, { error: err.message }, { "Cache-Control": "no-store" });
  }
  return true;
}

export async function handleBotsApi(request: IncomingMessage, response: ServerResponse, url: URL) {
  if (url.pathname === "/api/bots/host-storage") {
    const actor = currentRequestIdentity(), plane = controlPlane();
    if (actor?.provider !== "local-owner") throw new HttpError(403, "此操作仅供部署管理员使用");
    plane.identity.assertAuthority(actor);
    const storage = new BotHostPolicy(plane.database.sql);
    const headers = { "Cache-Control": "no-store" };
    if (request.method === "GET") sendJson(response, 200, storage.read(), headers);
    else if (request.method === "PUT") {
      assertSameOrigin(request);
      try { sendJson(response, 200, storage.save(await readJsonBody(request)), headers); }
      catch (error) {
        if (error instanceof z.ZodError) throw new HttpError(400, "保留天数须为 1–30 天，部署总容量须为 1–1024 MiB");
        throw error;
      }
    } else throw new HttpError(405, "不支持的 Bot 操作");
    return true;
  }
  const match = /^\/api\/bots(?:\/([a-f0-9-]+)(?:\/(runs|conversations|profile|data-access|configuration|invitations|listing|service)(?:\/([a-f0-9-]+)(?:\/files\/(\d{1,2}))?)?)?)?$/.exec(url.pathname);
  const external = /^\/api\/bots\/external(?:\/([^/]+)(?:\/(accept|allowance|renewal-markets|runs|conversations|editions|delivery|conversation-plan-events|push-address)(?:\/([a-f0-9-]+)(?:\/files\/(\d{1,2}))?)?)?)?$/.exec(url.pathname);
  if (!match && !external) return false;
  const project = url.searchParams.get("projectId");
  const method = request.method;
  try {
    if (external) {
      const [, id, action, runId, file] = external;
      if (!id && method === "GET") {
        const target = productRef.optional().parse(url.searchParams.get("product") ?? undefined);
        sendJson(response, 200, { bots: await accounts.directory(target) }, { "Cache-Control": "no-store" });
      }
      else if (id) {
        const product = productRef.parse(decodeURIComponent(id));
        if (!action && (method === "DELETE" || method === "PUT")) {
          assertSameOrigin(request);
          await accounts.setExternalVisibility(product, method === "PUT");
          sendJson(response, 200, { ok: true });
        } else if (!action && method === "PATCH") {
          const body = presentation.parse(await readJsonBody(request));
          const { name, summary, nameOverride, dutyOverride } = await accounts.updatePresentation(product, body);
          sendJson(response, 200, { name, description: summary, nameOverride, dutyOverride });
        } else if (action === "accept" && !runId && method === "POST") {
          await accounts.accept(product); sendJson(response, 200, { ok: true });
        } else if (action === "allowance" && !runId && method === "GET") {
          sendJson(response, 200, await accounts.allowance(product), { "Cache-Control": "no-store" });
        } else if (action === "renewal-markets" && !runId && method === "GET") {
          sendJson(response, 200, await accounts.renewalMarkets(product), { "Cache-Control": "no-store" });
        } else if (action === "editions" && !runId && method === "GET") {
          sendJson(response, 200, await accounts.editions(product, identity.parse(url.searchParams.get("conversationId")),
            z.string().max(80).optional().parse(url.searchParams.get("before") ?? undefined)), { "Cache-Control": "no-store" });
        } else if (action === "delivery" && runId && file !== undefined && (method === "GET" || method === "POST")) {
          const delivery = identity.parse(runId), conversationId = identity.parse(url.searchParams.get("conversationId"));
          const index = fileIndex.parse(file);
          await serveExternalBotOutput(request, response, project, product, delivery,
            () => invocation.deliveryResponse(product, delivery, conversationId, index));
        } else if (action === "delivery" && runId && file === undefined && method === "GET") {
          accounts.assertVisible(product);
          const delivery = identity.parse(runId), conversationId = identity.parse(url.searchParams.get("conversationId"));
          const result: BotDeliveryFiles = await invocation.run(product, { operation: "delivery", deliveryId: delivery, conversationId });
          const [{ files }] = withSavedBotOutputs(project, [{ id: delivery, files: result.files }]);
          sendJson(response, 200, { ...result, files }, { "Cache-Control": "no-store" });
        } else if (action === "push-address" && runId && file === undefined && method === "GET") {
          sendJson(response, 200, await accounts.readPushAddress(product, identity.parse(runId)), { "Cache-Control": "no-store" });
        } else if (action === "push-address" && runId && file === undefined && (method === "PUT" || method === "DELETE")) {
          assertSameOrigin(request);
          const conversationId = identity.parse(runId);
          const label = method === "PUT" ? z.strictObject({ label: z.string().trim().min(1).max(120) }).parse(await readJsonBody(request)).label : undefined;
          sendJson(response, 200, await accounts.pushAddress(product, conversationId, label));
        } else if (action === "conversation-plan-events" && runId && file === undefined && method === "GET") {
          const conversationId = identity.parse(runId);
          await relayBotEditionEvents(response, signal => accounts.conversationPlanEvents(product, conversationId, signal));
        } else if (action === "conversations" && runId && file === undefined && method === "GET") {
          accounts.assertVisible(product);
          await forwardBotFile(await invocation.workspaceResponse(product, identity.parse(runId)), response,
            () => accounts.assertVisible(product), maxBotArchiveBytes);
        } else if (action === "conversations" && runId && file === undefined && method === "DELETE") {
          const conversationId = identity.parse(runId);
          assertSameOrigin(request);
          sendJson(response, 202, await accounts.requestConversationErasure(product, conversationId));
        } else if (action === "conversations" && runId && file === undefined && method === "PATCH") {
          assertSameOrigin(request);
          const { title } = conversationTitle.parse(await readJsonBody(request));
          sendJson(response, 200, await invocation.run(product, { operation: "rename", conversationId: identity.parse(runId), title }));
        } else if (action === "runs" && !runId && method === "GET") {
          const query = readQuery(url);
          if (query.view !== "conversations") {
            const value: BotConversationPage = await invocation.run(product, query);
            sendJson(response, 200, { ...value, runs: withSavedBotOutputs(project, value.runs) }, { "Cache-Control": "no-store" });
          } else if (query.before || query.search) {
            sendJson(response, 200, await invocation.run(product, query), { "Cache-Control": "no-store" });
          } else {
            const [history, addresses] = await Promise.allSettled([
              invocation.run(product, query) as Promise<BotSessionPage>, accounts.deliveryDestinations(product),
            ]);
            if (history.status === "rejected" && (addresses.status === "rejected" || !addresses.value.length)) throw history.reason;
            const page = history.status === "fulfilled" ? history.value : { sessions: [] };
            const sessions = new Map(page.sessions.map(item => [item.id, item]));
            for (const address of addresses.status === "fulfilled" ? addresses.value : []) {
              const entry = sessions.get(address.id);
              sessions.set(address.id, { id: address.id, title: entry?.title ?? "Bot 会话",
                updatedAt: Math.max(entry?.updatedAt ?? 0, Date.parse(address.updatedAt)) });
            }
            sendJson(response, 200, { ...page, sessions: [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt) },
              { "Cache-Control": "no-store" });
          }
        }
        else if (action === "runs" && !runId && method === "POST") {
          accounts.assertVisible(product);
          await withBotSubmission("local", async () => {
            const input = await readTask(request);
            const { projectFiles, text, replyTo, ...body } = chatSubmit.extend({
              maximum, freeOnly: z.boolean().optional(), replyTo: identity.optional(),
            }).refine(value => !value.replyTo || !!value.conversationId).parse(input.command);
            const quote = replyTo && await accounts.deliveredMessage(product, body.conversationId!, replyTo);
            const quoted = quote?.slice(0, Math.max(0, Math.min(12_000, 40_000 - text.length - 64)));
            const prepared = await prepareBotChatMessage(project,
              quoted ? `关于这条定时推送：\n${quoted}\n\n我的问题：\n${text}` : text, projectFiles, input.files);
            accounts.assertVisible(product);
            sendJson(response, 202, await invocation.run(product, { operation: "run", ...body, text: prepared.text }, prepared.attachments));
          });
        } else if (action === "runs" && runId && file !== undefined && (method === "GET" || method === "POST")) {
          const run = identity.parse(runId), index = fileIndex.parse(file);
          await serveExternalBotOutput(request, response, project, product, run, () => invocation.downloadResponse(product, run, index));
        } else if (action === "runs" && runId && file === undefined && method === "GET") {
          const id = identity.parse(runId), after = parseBotRunProgress(url.searchParams.get("after"));
          await sendRunStatus(response, signal => invocation.status(product, id, after, signal), project);
        } else if (action === "runs" && runId && file === undefined && method === "DELETE") {
          sendJson(response, 200, await invocation.run(product, { operation: "cancel", runId: identity.parse(runId) }));
        } else throw new HttpError(405, "不支持的 Bot 操作");
      } else throw new HttpError(405, "不支持的 Bot 操作");
      return true;
    }
    const [, bot, section, run, file] = match!;
    if (!project || (bot && !identity.safeParse(bot).success) || (run && !identity.safeParse(run).success))
      throw new HttpError(400, "Bot 项目或任务标识无效");
    if (bot && section === "conversations" && run && file === undefined && method === "GET") {
      await sendBotWorkspace(response, localBots.exportWorkspace(project, bot, run));
    } else if (bot && section === "conversations" && run && file === undefined && method === "DELETE") {
      await localBots.deleteConversation(project, bot, run);
      sendJson(response, 200, { ok: true });
    } else if (bot && section === "conversations" && run && method === "PATCH") {
      assertSameOrigin(request);
      localBots.renameConversation(project, bot, run, conversationTitle.parse(await readJsonBody(request)).title);
      sendJson(response, 200, { ok: true });
    } else if (bot && section && section !== "runs") {
      if (run) throw new HttpError(405, "不支持的 Bot 操作");
      if (section === "profile" && method === "PATCH") {
        sendJson(response, 200, { bot: localBots.updateProfile(project, bot, profile.parse(await readJsonBody(request))) });
      } else if (section === "data-access" && method === "GET") {
        sendJson(response, 200, await localBots.dataAccess(project, bot,
          url.searchParams.get("directory") ?? "", url.searchParams.get("search")?.slice(0, 255) ?? ""), { "Cache-Control": "no-store" });
      } else if (section === "data-access" && method === "PUT") {
        assertSameOrigin(request);
        sendJson(response, 200, { policy: await localBots.updateDataAccess(project, bot, await readJsonBody(request)) });
      } else if (section === "configuration" && method === "GET") {
        sendJson(response, 200, await hostedBotConfiguration.inspect(project, bot), { "Cache-Control": "no-store" });
      } else if (section === "configuration" && method === "POST") {
        z.strictObject({}).parse(await readJsonBody(request));
        sendJson(response, 200, await hostedBotConfiguration.apply(project, bot));
      } else if (section === "invitations" && method === "GET") {
        const after = z.string().max(320).optional().parse(url.searchParams.get("after") ?? undefined);
        sendJson(response, 200, await publication.invitations(project, bot, after), { "Cache-Control": "no-store" });
      } else if (section === "invitations" && method === "PUT") {
        const body = z.strictObject({ email: z.string().trim().max(320).pipe(z.email()), enabled: z.boolean() }).parse(await readJsonBody(request));
        await publication.invite(project, bot, body.email, body.enabled); sendJson(response, 200, { ok: true });
      } else if (section === "listing" && method === "PUT") {
        const body = z.strictObject({ listed: z.boolean() }).parse(await readJsonBody(request));
        await publication.listing(project, bot, body.listed); sendJson(response, 200, { ok: true });
      } else if (section === "service" && method === "PUT") {
        const body = z.strictObject({ action: z.enum(["pause", "resume", "retire"]), reason: z.string().trim().min(4).max(300),
          confirmRetirement: z.literal(true).optional() }).parse(await readJsonBody(request));
        await publication.service(project, bot, body.action, body.reason, body.confirmRetirement); sendJson(response, 200, { ok: true });
      } else throw new HttpError(405, "不支持的 Bot 操作");
    } else if (!bot && method === "GET") sendJson(response, 200, localBots.directory(project));
    else if (!bot && method === "POST") {
      const { agentId, shortcut: visible, ...settings } = create.parse(await readJsonBody(request));
      sendJson(response, 201, { bot: localBots.create(project, agentId, visible, settings) });
    } else if (bot && !section && method === "DELETE") sendJson(response, 200, localBots.removeOwned(project, bot));
    else if (bot && !section && method === "PATCH") {
      const body = z.union([shortcut, rename]).parse(await readJsonBody(request));
      sendJson(response, 200, { bot: "shortcut" in body ? localBots.shortcut(project, bot, body.shortcut) : localBots.updateProfile(project, bot, body) });
    } else if (bot && section === "runs" && !run && method === "GET") {
      const { view, conversationId, before, search } = readQuery(url);
      if (view === "conversations") sendJson(response, 200, localBots.sessions(project, bot, before, search));
      else {
        const page = conversationId ? localBots.conversation(project, bot, conversationId, before) : { runs: localBots.runs(project, bot) };
        sendJson(response, 200, { ...page, runs: withSavedBotOutputs(project, page.runs) });
      }
    }
    else if (bot && section === "runs" && !run && method === "POST") {
      await withBotSubmission("local", async () => {
        const input = await readTask(request), { requestId, text, conversationId, projectFiles } = chatSubmit.parse(input.command);
        const prepared = await prepareBotChatMessage(project, text, projectFiles, input.files);
        sendJson(response, 202, { run: await localBots.submit(project, bot, requestId, { conversationId, ...prepared }) });
      });
    } else if (bot && section === "runs" && run && file !== undefined && (method === "GET" || method === "POST")) {
      const index = fileIndex.parse(file), asset = localBots.download(project, bot, run, index);
      if (!asset) throw new HttpError(404, "Bot 文件已过期或不存在");
      if (method === "POST") sendJson(response, 200, await saveBotOutput(project, run, asset, () => {
        if (!localBots.download(project, bot, run, index)) throw new HttpError(404, "Bot 文件已过期或不存在");
      }));
      else sendBotFile(response, asset);
    } else if (bot && section === "runs" && run && file === undefined && method === "GET") {
      const after = parseBotRunProgress(url.searchParams.get("after"));
      await sendRunStatus(response, signal => localBots.runStatus(project, bot, run, after, signal), project);
    } else if (bot && run && file === undefined && method === "DELETE") {
      localBots.cancel(project, bot, run); sendJson(response, 200, { ok: true });
    } else throw new HttpError(405, "不支持的 Bot 操作");
  } catch (error) {
    if (response.headersSent || response.destroyed) { if (!response.destroyed) response.destroy(); return true; }
    if (error instanceof HttpError) throw error;
    if (!(error instanceof z.ZodError) && !(error instanceof BotServiceError)
      && !(error instanceof BotSourceModelError) && !(error instanceof BotRunFailure)) {
      console.error(`[Pinory] Bot API failed for ${request.method} ${url.pathname}`, error);
      sendJson(response, 500, { error: "Bot 操作失败" }, { "Cache-Control": "no-store" });
      return true;
    }
    const message = error instanceof z.ZodError ? "Bot 参数无效" : error.message;
    sendJson(response, error instanceof BotServiceError ? error.status : 400, {
      error: message, ...(error instanceof BotSourceModelError ? { code: error.code } : {}),
    }, { "Cache-Control": "no-store" });
  }
  return true;
}
