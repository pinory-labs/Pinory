import { createHash } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { pinoryHostOrigin, trustedEndpoint } from "../platform/addresses.ts";
import { hostConnection } from "../platform/hosts.ts";
import { workspaceShellPolicy } from "../workspace-policy.ts";
import { readServiceJson } from "../platform/http.ts";
import { BotAccountPlatform, productRef } from "./account-platform.ts";
import { botInputDigest, digest } from "./repository.ts";
import type { TaskFile } from "./task-files.ts";
import { botRequestBody } from "./wire.ts";
import { BotServiceError } from "./failure.ts";
import type { BotRunProgress, BotRunStatusResponse } from "../../shared/bots.ts";
import { botRunWaitHeader } from "./run-changes.ts";

export const botDispatch = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("read"), view: z.literal("conversations").optional(),
    conversationId: z.uuid().optional(), before: z.uuid().optional(), search: z.string().trim().min(1).max(100).optional() })
    .refine(command => !(command.view && command.conversationId) && (!command.search || command.view === "conversations")),
  z.strictObject({ operation: z.literal("erase"), conversationId: z.uuid().optional() }),
  z.strictObject({ operation: z.literal("rename"), conversationId: z.uuid(), title: z.string().trim().min(1).max(120) }),
  z.strictObject({ operation: z.literal("workspace-export"), conversationId: z.uuid() }),
  z.strictObject({ operation: z.literal("status"), runId: z.uuid() }),
  z.strictObject({ operation: z.literal("run"), requestId: z.uuid(), text: z.string().trim().min(1).max(40_000),
    maximum: z.number().int().min(1).max(1e12), freeOnly: z.boolean().optional(), conversationId: z.uuid().optional() }),
  z.strictObject({ operation: z.literal("cancel"), runId: z.uuid() }),
  z.strictObject({ operation: z.literal("download"), runId: z.uuid(), file: z.number().int().min(0).max(31) }),
  z.strictObject({ operation: z.literal("delivery"), deliveryId: z.uuid(), conversationId: z.uuid(), file: z.number().int().min(0).max(31).optional() }),
]);
type Dispatch = z.infer<typeof botDispatch>;
type RunDispatch = Extract<Dispatch, { operation: "run" }>;
const productPath = "/api/bot-invocation/";
export const botCallerId = (issuer: string, subject: string) =>
  createHash("sha256").update(issuer + "\n" + subject).digest("hex");
const binding = (command: Dispatch, files: TaskFile[]) => command.operation === "run" && files.length
  ? digest([command, botInputDigest({ text: command.text, attachments: files })]) : digest(command);

/** Invocations use a short audience-and-command-bound ticket, never an account login token. */
export class BotInvocationTransport {
  private readonly platform = new BotAccountPlatform();
  private jwks?: { url: string; keys: ReturnType<typeof createRemoteJWKSet> };

  private grant(product: string, request: Dispatch, files: TaskFile[], signal?: AbortSignal) {
    return this.platform.invocation(product, request.operation, binding(request, files),
      request.operation === "run" ? { maximum: request.maximum, freeOnly: request.freeOnly } : undefined,
      "conversationId" in request && request.operation !== "erase" ? request.conversationId : undefined, signal,
      request.operation === "delivery" ? request.deliveryId : undefined);
  }
  async authorizeLocalRun(product: string, command: RunDispatch, files: TaskFile[]) {
    const request = botDispatch.parse(command);
    const target = await this.grant(product, request, files);
    const proof = await this.authenticate(productPath + encodeURIComponent(product), `Bearer ${target.token}`);
    proof.assert(request, files);
    return proof;
  }
  private async dispatch(product: string, command: Dispatch, files: TaskFile[] = [], signal?: AbortSignal, after?: BotRunProgress) {
    signal?.throwIfAborted();
    // Sender and author host hash the same parsed shape, independent of JSON key order.
    const request = botDispatch.parse(command);
    const target = await this.grant(product, request, files, signal);
    const destination = new URL(productPath + encodeURIComponent(product), pinoryHostOrigin(target.origin, target.issuer));
    const payload = botRequestBody(request, files);
    const timeout = AbortSignal.timeout(request.operation === "download" || request.operation === "workspace-export" ? 125_000 : 15_000);
    return fetch(destination, { method: "POST", redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { ...(payload.contentType ? { "content-type": payload.contentType } : {}), authorization: "Bearer " + target.token,
        ...(request.operation === "status" && after ? { [botRunWaitHeader]: after } : {}) },
      body: payload.body });
  }
  downloadResponse(product: string, runId: string, file: number) {
    return this.dispatch(product, { operation: "download", runId, file });
  }
  workspaceResponse(product: string, conversationId: string) {
    return this.dispatch(product, { operation: "workspace-export", conversationId });
  }
  deliveryResponse(product: string, deliveryId: string, conversationId: string, file: number) {
    return this.dispatch(product, { operation: "delivery", deliveryId, conversationId, file });
  }
  async run(product: string, request: Exclude<Dispatch, { operation: "download" | "workspace-export" }>, files: TaskFile[] = [], signal?: AbortSignal) {
    return this.result(await this.dispatch(product, request, files, signal));
  }
  async status(product: string, runId: string, after?: BotRunProgress, signal?: AbortSignal): Promise<BotRunStatusResponse> {
    // Advisory only. The existing ticket still binds the caller, Bot and run;
    // an older author host simply ignores the hint and returns immediately.
    return this.result(await this.dispatch(product, { operation: "status", runId }, [], signal, after));
  }
  private async result(response: Response) {
    const result = await readServiceJson(response);
    if (response.status === 429) throw new BotServiceError(429, "Bot 当前繁忙，请稍后再试");
    if (!response.ok) throw new Error(result.error ?? "Bot 服务暂不可用");
    return result;
  }

  async authenticate(pathname: string, header: string | undefined) {
    const product = productRef.parse(decodeURIComponent(pathname.slice(productPath.length)));
    const ticket = header?.match(/^Bearer ([A-Za-z0-9_.-]{1,8192})$/)?.[1];
    const host = hostConnection().summary();
    if (!ticket || !host || host.releasing) throw new Error("Bot 请求没有授权");
    const config = await hostConnection().configuration();
    const endpoint = trustedEndpoint(String(config.serverMetadata().jwks_uri), new URL(host.issuer).origin);
    if (!this.jwks || this.jwks.url !== endpoint.href) this.jwks = { url: endpoint.href, keys: createRemoteJWKSet(endpoint, { timeoutDuration: 5000 }) };
    const { payload } = await jwtVerify(ticket, this.jwks.keys, {
      issuer: host.issuer, audience: `pinory-bot-host:${host.hostId}`, algorithms: ["EdDSA", "RS256", "ES256"],
      maxTokenAge: "30s", requiredClaims: ["iat", "exp", "sub", "jti"],
    });
    if (!payload.sub || payload.client_id !== host.clientId || payload.bot !== product ||
        hostConnection().summary()?.clientId !== host.clientId) throw new Error("Bot 请求与授权不符");
    if (payload.operation === "run" && !workspaceShellPolicy().hostedBots) throw new Error("Bot 当前不接受新任务");
    const user = botCallerId(host.issuer, payload.sub);
    const erasures = z.array(z.uuid()).max(16).default([]).parse(payload.erasures);
    return { product, user, subject: payload.sub, version: z.string().regex(/^[a-f0-9]{64}$/).parse(payload.release), ticket, erasures,
      reservationId: z.uuid().parse(payload.jti),
      operation: payload.operation, assert: (request: Dispatch, files: TaskFile[]) => {
        if (payload.operation !== request.operation || payload.binding !== binding(request, files) ||
            (payload.conversation !== undefined && (!("conversationId" in request) || request.conversationId !== payload.conversation)) ||
            (request.operation === "delivery" && payload.delivery_id !== request.deliveryId) ||
            (request.operation === "run" ? payload.maximum !== request.maximum : files.length))
          throw new Error("Bot 请求与授权不符");
      } };
  }
}
