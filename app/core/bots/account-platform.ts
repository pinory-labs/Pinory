import { z } from "zod";
import { hostConnection } from "../platform/hosts.ts";
import { serviceAccounts } from "../platform/index.ts";
import { readServiceJson, retryServiceRead } from "../platform/http.ts";
import { waitFor } from "../security/abortable-wait.ts";
import { trustedEndpoint } from "../platform/addresses.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import { controlPlane } from "../control-plane/index.ts";
import { BotDirectoryAliases } from "./directory-aliases.ts";
import { botAvailabilityReasons, type BotPresentationPatch, type BotPushInbox } from "../../shared/bots.ts";
import { botRunMeter, type BotModelUsage } from "./model-usage.ts";

export const productRef = z.string().regex(/^[a-z0-9][a-z0-9:._/-]{2,159}$/);
const fingerprint = z.string().regex(/^[a-f0-9]{64}$/);
const configuration = z.object({
  state: z.enum(["private", "live", "paused", "retired"]),
  activeDigest: fingerprint.nullable(),
  pendingDigest: fingerprint.nullable(),
});
export function realAccount(issuer: string, subject: string) {
  return serviceAccounts()
    .list()
    .find(
      (a) =>
        !a.id.includes(".") && a.issuer === issuer && a.subject === subject,
    );
}
export const availableBot = z.object({
  id: productRef,
  name: z.string(),
  summary: z.string(),
  base_url: z.url().nullable(),
  service_state: z.enum(["live", "paused", "retired"]),
  accepted_at: z.iso.datetime().nullable(),
  pending_invitation: z.boolean().optional(),
  unavailable_reason: z.enum(botAvailabilityReasons).nullish(),
  source: z.enum(["invitation", "purchase"]),
  history_only: z.boolean().optional(),
});
function displayBot(
  entry: z.infer<typeof availableBot>,
  profile: BotPresentationPatch & { hidden?: boolean } = {},
) {
  return {
    ...entry,
    name: profile.name ?? entry.name,
    summary: profile.description ?? entry.summary,
    publishedName: entry.name,
    nameOverride: profile.name,
    dutyOverride: profile.description,
    shortcut: !profile.hidden,
  };
}
const scheduledOccurrence = z.object({
  id: z.uuid(),
  product: productRef,
  subject: z.string().min(1),
  digest: fingerprint,
  text: z.string().min(1).max(4000),
});
const planPath = (product: string, conversation?: string) =>
  `/account/bots/${encodeURIComponent(product)}/conversation-plans${conversation ? "/" + conversation : ""}`;

/** Management uses the logged-in person. Background tasks use signed host requests only. */
export class BotAccountPlatform {
  private readonly aliases = new BotDirectoryAliases();

  private resolveAccount() {
    const host = hostConnection().summary(),
      caller = currentRequestIdentity();
    if (!caller) throw new Error("请登录 Pinory");
    const control = controlPlane().identity;
    control.assertAuthority(caller);
    const local =
      caller.provider === "local-owner" && !control.managed
        ? control.binding()
        : undefined;
    const linked =
      caller.provider === "oidc" &&
      host &&
      !host.releasing &&
      caller.issuer === host.issuer &&
      caller.subject
        ? { issuer: host.issuer, subject: caller.subject }
        : local;
    if (!linked) throw new Error("请使用此 Pinory 关联的个人账号");
    const account = realAccount(linked.issuer, linked.subject);
    if (!account) throw new Error("请重新登录账号系统");
    return { ...linked, accountId: account.id, hostId: host?.hostId };
  }
  assertVisible(product: string) {
    const { issuer, subject } = this.resolveAccount();
    if (this.aliases.profiles(issuer, subject).get(product)?.hidden)
      throw new Error("此 Bot 已从列表移除");
  }
  private async userRequest(
    path: string,
    method: string,
    body: unknown,
    identity: ReturnType<BotAccountPlatform["resolveAccount"]>,
    signal: AbortSignal,
  ) {
    const { issuer, accountId, hostId } = identity;
    if (path.includes("{host}") && !hostId)
      throw new Error("请使用此 Pinory 关联的个人账号");
    const origin = new URL(issuer).origin;
    const endpoint = trustedEndpoint(
      origin + "/api/v1" + path.replace("{host}", hostId ?? ""),
      origin,
    );
    signal.throwIfAborted();
    const token = await waitFor(serviceAccounts().token(accountId), signal);
    return fetch(endpoint, {
      method,
      redirect: "error",
      signal,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  private async asUser(
    path: string,
    method = "GET",
    body?: unknown,
    identity = this.resolveAccount(),
    signal?: AbortSignal,
    retryRead = false,
  ) {
    const timeout = AbortSignal.timeout(10_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const read = async () => {
      const response = await this.userRequest(path, method, body, identity, deadline);
      return { response, data: await readServiceJson(response) };
    };
    const { response, data } = retryRead ? await retryServiceRead(method, read, deadline) : await read();
    if (!response.ok)
      throw new Error(data.error?.message ?? "账号系统暂不可用");
    return data;
  }
  async applyConfiguration(body: Record<string, unknown>) {
    return z
      .object({ product: productRef, digest: fingerprint, configuration })
      .parse(
        await this.asUser("/integrations/hosts/{host}/bot-releases", "POST", {
          ...body,
          apply: true,
          // Older account systems require a scope summary. Send an empty one:
          // the source Pinory owns the real grants and enforces them at runtime.
          scope: { extensions: [], skills: [], files: [] },
        }),
      );
  }
  async configuration(product: string) {
    const query = new URLSearchParams({ product });
    return configuration.parse(
      await this.asUser(
        `/integrations/hosts/{host}/bot-configuration?${query}`,
      ),
    );
  }
  async invitations(product: string, after?: string) {
    const query = new URLSearchParams({ product, ...(after ? { after } : {}) });
    const result = await this.asUser(
      `/integrations/hosts/{host}/bot-invitations?${query}`,
    );
    return z
      .object({
        state: z.enum(["private", "live", "paused", "retired"]),
        items: z
          .array(z.object({ email: z.string(), accepted: z.boolean() }))
          .max(30),
        after: z.string().max(320).optional(),
      })
      .parse(result);
  }
  async invite(product: string, email: string, enabled: boolean) {
    await this.asUser("/integrations/hosts/{host}/bot-invitations", "PUT", {
      product,
      email,
      enabled,
    });
  }
  async listing(product: string, listed: boolean) {
    await this.asUser("/integrations/hosts/{host}/bot-listings", "PUT", {
      product,
      listed,
    });
  }
  async service(
    product: string,
    action: "pause" | "resume" | "retire",
    reason: string,
    confirmRetirement?: true,
  ) {
    await this.asUser("/integrations/hosts/{host}/bot-service", "PUT", {
      product,
      action,
      reason,
      confirmRetirement,
    });
  }
  private async entries(
    identity: ReturnType<BotAccountPlatform["resolveAccount"]>,
    product?: string,
    signal?: AbortSignal,
  ) {
    const path = product ? `/account/bots?${new URLSearchParams({ product })}` : "/account/bots";
    return z
      .object({ items: z.array(availableBot).max(200) })
      .parse(await this.asUser(path, "GET", undefined, identity, signal, true))
      .items;
  }
  async directory(product?: string, signal?: AbortSignal) {
    const identity = this.resolveAccount(),
      entries = await this.entries(identity, product, signal);
    const profiles = this.aliases.profiles(identity.issuer, identity.subject);
    return entries.map((item) => displayBot(item, profiles.get(item.id)));
  }
  async updatePresentation(product: string, patch: BotPresentationPatch) {
    const identity = this.resolveAccount();
    const entry = (await this.entries(identity, product)).find(
      (item) => item.id === product,
    );
    if (!entry) throw new Error("当前账号没有此 Bot 的使用权");
    const current = this.resolveAccount();
    if (
      current.issuer !== identity.issuer ||
      current.subject !== identity.subject
    )
      throw new Error("登录账号已改变，请重新打开 Bot");
    return displayBot(
      entry,
      this.aliases.update(identity.issuer, identity.subject, product, patch),
    );
  }
  async setExternalVisibility(
    product: string,
    visible: boolean,
  ) {
    const identity = this.resolveAccount();
    const entry = (await this.entries(identity, product)).find(
      (item) => item.id === product,
    );
    if (!entry) throw new Error("当前账号没有此 Bot 的使用权");
    const current = this.resolveAccount();
    if (
      current.issuer !== identity.issuer ||
      current.subject !== identity.subject
    )
      throw new Error("登录账号已改变，请重新打开 Bot");
    if (entry.service_state === "retired" && !visible) {
      await this.asUser(`/account/bots/${encodeURIComponent(product)}/directory-entry`, "DELETE", undefined, identity);
      return;
    }
    this.aliases.setHidden(
      identity.issuer,
      identity.subject,
      product,
      !visible,
    );
  }
  async accept(product: string) {
    await this.asUser(
      `/account/bots/${encodeURIComponent(product)}/accept`,
      "POST",
      {},
    );
  }
  allowance(product: string) {
    this.assertVisible(product);
    return this.asUser(`/account/bots/${encodeURIComponent(product)}/allowance`);
  }
  async renewalMarkets(product: string) {
    this.assertVisible(product);
    return z.object({ items: z.array(z.object({
      name: z.string(), url: z.url({ protocol: /^https?$/ }),
    })).max(30) }).parse(await this.asUser(`/account/bots/${encodeURIComponent(product)}/renewal-markets`));
  }
  async editions(
    product: string,
    conversationId: string,
    before?: string,
  ): Promise<BotPushInbox> {
    this.assertVisible(product);
    return z
      .object({
        before: z.string().optional(),
        items: z
          .array(
            z.object({
              id: z.uuid(),
              dueAt: z.iso.datetime(),
              publishedAt: z.iso.datetime(),
              text: z.string(),
              conversationId: z.uuid(),
              hasFiles: z.boolean(),
            }),
          )
          .max(32),
      })
      .parse(
        await this.asUser(
          `/account/bots/${encodeURIComponent(product)}/editions?${new URLSearchParams({ conversationId, ...(before ? { before } : {}) })}`,
        ),
      );
  }
  async deliveryDestinations(product: string) {
    this.assertVisible(product);
    return z
      .object({
        sessions: z
          .array(z.object({ id: z.uuid(), updatedAt: z.iso.datetime() }))
          .max(32),
      })
      .parse(
        await this.asUser(
          `/account/bots/${encodeURIComponent(product)}/delivery-destinations`,
        ),
      ).sessions;
  }
  async deliveredMessage(product: string, conversationId: string, id: string) {
    this.assertVisible(product);
    return z.object({ text: z.string() }).parse(await this.asUser(
      `/account/bots/${encodeURIComponent(product)}/editions/${id}?${new URLSearchParams({ conversationId })}`,
    )).text;
  }
  async removeConversationPlan(product: string, conversation?: string) {
    const response = await this.userRequest(
      planPath(product, conversation),
      "DELETE",
      undefined,
      this.resolveAccount(),
      AbortSignal.timeout(10_000),
    );
    await response.body?.cancel();
    // Older account servers have no plan route.
    if (!response.ok && response.status !== 404)
      throw new Error("无法停止此 Bot 的定时任务");
  }
  async eraseConversationScheduling(product: string, conversation?: string) {
    const path = `/account/bots/${encodeURIComponent(product)}/conversation-scheduling`;
    const response = await this.userRequest(
      path + (conversation ? `?${new URLSearchParams({ conversation })}` : ""),
      "DELETE",
      undefined,
      this.resolveAccount(),
      AbortSignal.timeout(10_000),
    );
    await response.body?.cancel();
    if (response.status === 404)
      await this.removeConversationPlan(product, conversation);
    else if (!response.ok) throw new Error("无法清理此 Bot 会话的定时任务");
  }
  async requestConversationErasure(product: string, conversation: string) {
    return z.object({ pending: z.literal(true) }).parse(await this.asUser(
      `/account/bots/${encodeURIComponent(product)}/conversation-scheduling?${new URLSearchParams({ conversation, eraseHistory: "true" })}`,
      "DELETE",
    ));
  }
  acknowledgeErasure(entry: { product: string; subject: string; conversation: string }, signal: AbortSignal) {
    return hostConnection().botUsage({ operation: "acknowledge-erasure", ...entry }, signal);
  }
  conversationPlanEvents(
    product: string,
    conversation: string,
    signal: AbortSignal,
  ) {
    this.assertVisible(product);
    return this.userRequest(
      planPath(product, conversation) + "/events",
      "GET",
      undefined,
      this.resolveAccount(),
      AbortSignal.any([signal, AbortSignal.timeout(65_000)]),
    );
  }
  async dueConversationWork(signal: AbortSignal) {
    return z
      .object({
        erasures: z.array(z.object({ product: productRef, subject: z.string().min(1).max(160), conversation: z.uuid() })).max(16).default([]),
        plans: z
          .array(
            scheduledOccurrence.extend({
              conversationId: z.uuid(),
              dueAt: z.iso.datetime(),
              maximum: z.number().int().min(1).max(1e12),
              freeOnly: z.boolean(),
              push: z.boolean().default(false),
              waitingForAdmission: z.boolean().default(false),
            }),
          )
          .max(16)
          .default([]),
      })
      .parse(
        await hostConnection().botUsage(
          { operation: "due-conversation-work" },
          signal,
        ),
      );
  }
  async scheduledReceipt(id: string, signal: AbortSignal) {
    return z
      .object({ ticket: z.string().min(1).max(8192) })
      .parse(
        await hostConnection().botUsage(
          { operation: "scheduled-receipt", id },
          signal,
        ),
      ).ticket;
  }
  runTasks(
    id: string,
    scope: string,
    conversation: string,
    task: import("../../../resources/extension-runtime/bot-task-contract.ts").BotTaskManageRequest,
    signal?: AbortSignal,
  ) {
    return hostConnection().botUsage(
      { operation: "run-tasks", id, scope, conversation, task },
      signal,
    );
  }
  async acknowledgePlan(
    id: string,
    outcome: "queued" | "completed" | "failed" | "missing-conversation",
    signal: AbortSignal,
    delivery?: { text: string; files: NonNullable<import("../../shared/bots.ts").BotRunView["files"]> },
  ) {
    await hostConnection().botUsage(
      { operation: "acknowledge-plan", id, outcome, ...delivery },
      signal,
    );
  }
  async taskCatalog(scope: string, method = "GET", body?: Record<string, unknown>, signal?: AbortSignal) {
    const identity = this.resolveAccount();
    return this.asUser(
      `/account/bot-tasks/${scope}`,
      method,
      body && {
        ...body,
        ...(method === "PUT" && body.direction === "push"
          ? { host: identity.hostId }
          : {}),
      },
      identity,
      signal,
      true,
    );
  }
  pushAddress(product: string, conversation: string, label?: string) {
    this.assertVisible(product);
    return this.asUser(
      `/account/bots/${encodeURIComponent(product)}/push-addresses/${conversation}`,
      label === undefined ? "DELETE" : "PUT",
      label === undefined ? undefined : { label },
    );
  }
  readPushAddress(product: string, conversation: string) {
    return this.asUser(`/account/bots/${encodeURIComponent(product)}/push-addresses/${conversation}`);
  }
  async invocation(
    product: string,
    operation: "read" | "status" | "run" | "cancel" | "download" | "erase" | "rename" | "workspace-export" | "delivery",
    binding: string,
    options?: { maximum: number; freeOnly?: boolean },
    conversation?: string,
    signal?: AbortSignal,
    deliveryId?: string,
  ) {
    const identity = this.resolveAccount();
    const grant = z
      .object({ origin: z.url(), token: z.string() })
      .parse(
        await this.asUser(
          `/account/bots/${encodeURIComponent(product)}/invocation`,
          "POST",
          { operation, binding, ...options, ...(conversation ? { conversation } : {}), ...(deliveryId ? { deliveryId } : {}) },
          identity,
          signal,
        ),
      );
    return { ...grant, issuer: identity.issuer };
  }
  async reserve(
    id: string,
    product: string,
    user: string,
    maximum: number,
    digest: string,
    receipt: string,
    signal: AbortSignal,
    authorOffer?: string,
  ) {
    return z
      .object({
        state: z.enum(["held", "settled", "released"]),
        digest: fingerprint,
        grant: z.enum(["owner", "purchase", "invitation"]).optional(),
        metering: z.literal("host"),
        meter: botRunMeter.optional(),
      }).refine(result => (result.grant === "purchase") === Boolean(result.meter))
      .parse(
        await hostConnection().botUsage(
          { operation: "reserve", id, product, user, maximum, digest, receipt, metering: "host", offer: authorOffer },
          signal,
        ),
      );
  }
  async reportSourceReadiness(product: string, digest: string, ready: boolean, signal?: AbortSignal) {
    return z.object({ current: z.boolean(), ready: z.boolean() }).parse(
      await hostConnection().botUsage({ operation: "source-readiness", product, digest, ready }, signal));
  }
  async inference(id: string, offer: string, signal: AbortSignal) {
    return z.object({ key: z.string(), token: z.string(), modelApiBase: z.url() }).parse(
      await hostConnection().botUsage({ operation: "inference", id, offer }, signal));
  }
  async authorized(id: string, signal: AbortSignal) {
    return z
      .object({ authorized: z.boolean() })
      .parse(
        await hostConnection().botUsage(
          { operation: "authorized", id },
          signal,
        ),
      ).authorized;
  }
  async finish(id: string, resultDigest?: string, usage?: BotModelUsage) {
    return z
      .object({
        state: z.enum(["held", "settled", "released", "not_reserved"]),
        charged: z.string(),
      })
      .parse(
        await hostConnection().botUsage({
          operation: "finish",
          id,
          ...(resultDigest ? { resultDigest } : {}),
          ...(resultDigest && usage ? { usage } : {}),
        }),
      );
  }
}
