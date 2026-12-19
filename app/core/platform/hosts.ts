import * as oauth from "openid-client";
import { createHash, randomUUID } from "node:crypto";
import { exportJWK, generateKeyPair, importJWK, SignJWT, type JWK } from "jose";
import { z } from "zod";
import { controlPlane } from "../control-plane/index.ts";
import { hostStateDir } from "../paths.ts";
import { installation } from './installation.ts';
import { withRequestIdentity } from "../request-identity.ts";
import type { OwnerSession } from "../control-plane/identity.ts";
import { PlatformCredentials } from "./credentials.ts";
import { serviceAccounts } from "./index.ts";
import { AccountRenewalError } from "./accounts.ts";
import { accountOrigin, pinoryHostOrigin, trustedEndpoint } from "./addresses.ts";
import { readServiceJson } from "./http.ts";
import { externalAccountDisplayName, type ManagedLoginResult, type SessionClient, type UserIdentity } from "../../shared/identity.ts";
import { HostControlAgent } from "./host-control.ts";
import { assignedAccess } from "./delivery.ts";
import { storageReportTotals } from "../control-plane/project-storage-reports.ts";
import { BotHostPolicy } from "../bots/host-policy.ts";
import { forgetHostSources, receiveHostSources } from "./download-sources.ts";
import { managedBotDrain,removeManagedBots } from '../bots/host-release.ts';
import { pathKey } from "../path-utils.ts";
import { projectComputeLimit, setProjectComputeLimit } from "../control-plane/project-compute-limits.ts";
import { projectContainers } from "../security/sandbox/project-containers.ts";

type Connection = {
  hostId: string;
  clientId: string;
  issuer: string;
  resource: string;
  name: string;
  baseUrl: string;
  releasing?: boolean;
  draining?: boolean;
};
type Flow = {
  exportOnly?:boolean;
  state: string;
  nonce: string;
  verifier: string;
  projectId?: string;
  bot?: string;
  recovery?: boolean;
  expiresAt: number;
};
const loginScope =
  "openid profile email offline_access services:read models:read models:use preferences:write licensing:read licensing:use systems:read bots:use market:read market:download market:community market:publish";

async function loginDisplayName(
  config: oauth.Configuration,
  accessToken: string,
  subject: string,
  claims?: oauth.IDToken,
): Promise<string> {
  const metadata = config.serverMetadata();
  let profile: oauth.UserInfoResponse | undefined;
  if (metadata.userinfo_endpoint) {
    try {
      trustedEndpoint(metadata.userinfo_endpoint, new URL(metadata.issuer).origin);
      profile = await oauth.fetchUserInfo(config, accessToken, subject);
    } catch {
      // Profile data is optional; only the validated token and project assignments grant access.
    }
  }
  return externalAccountDisplayName(profile?.name, subject)
    || externalAccountDisplayName(claims?.name, subject)
    || externalAccountDisplayName(profile?.email, subject)
    || externalAccountDisplayName(claims?.email, subject);
}

class AccessServiceUnavailable extends Error {}

export class HostLoginError extends Error {
  readonly result: Extract<ManagedLoginResult, "not-assigned" | "expired">;

  constructor(result: HostLoginError["result"], message: string) {
    super(message);
    this.result = result;
  }
}

export class HostConnection {
  private readonly control = new HostControlAgent({
    connected: () => Boolean(this.summary()),
    unavailable: () => {
      // A failed control read means the account service is no longer the
      // source of truth for this host. Do not keep presenting the last
      // publication decision while the connection is unknown.
      this.botHosting = undefined;
      this.onHostControlUnavailable?.();
    },
    request: (action, payload, signal) =>
      this.controlRequest(action, payload, signal),
    release: () => this.disconnect(),
  }, undefined, {
    storageFacts: () => {
      const plane=controlPlane(), totals=storageReportTotals(plane.database.sql);
      return plane.projects.list().map(p=>({id:p.id,managed:!!p.managedStorage,...totals.get(p.id)}));
    },
    list: () => controlPlane().projects.list().map(project => ({ id: project.id, mode: project.executionMode })),
    apply: async (projectId, mode, signal) => {
      const { applyProjectExecutionSettings } = await import("../execution-lifecycle.ts");
      return (await applyProjectExecutionSettings(projectId, { executionMode: mode }, signal)).executionMode;
    },
  }, async ({ projectId, cpuCores, memoryBytes }, signal) => {
    const plane = controlPlane();
    const budget = { cpuCores: cpuCores ?? undefined, memoryBytes: memoryBytes ?? undefined };
    const runtime = await projectContainers.validateResourceBudget(budget);
    signal.throwIfAborted();
    const project = plane.projects.find(projectId);
    if (!project) throw new Error("项目不存在");
    if (project.executionMode !== "project-isolated" && (cpuCores !== null || memoryBytes !== null))
      throw new Error("只有项目隔离模式可以应用 CPU 和内存上限");
    await projectContainers.applyResourceBudget(project.path, budget, () => {
      setProjectComputeLimit(plane.database, { id: project.id, pathKey: pathKey(project.path) }, budget);
    }, runtime);
  });
  private onBotHostPolicyChanged?: () => void;
  private onHostControlUnavailable?: () => void;
  private botHosting?: { connection: Connection; status: "legacy" | "approved" | "unapproved"; checkedAt: number };

  botHostingStatus(connection: Connection): "legacy" | "approved" | "unapproved" | undefined {
    const value = this.botHosting;
    if (value && !connection.releasing && Date.now() - value.checkedAt < 120_000 &&
        value.connection.clientId === connection.clientId && value.connection.hostId === connection.hostId &&
        value.connection.issuer === connection.issuer) return value.status;
  }

  start(events?: { botPolicyChanged: () => void; controlUnavailable: () => void }): void {
    const database = controlPlane().database;
    projectContainers.setResourceBudgetProvider((path) => projectComputeLimit(database, pathKey(path)));
    if (events) {
      this.onBotHostPolicyChanged = events.botPolicyChanged;
      this.onHostControlUnavailable = events.controlUnavailable;
    }
    if (this.summary())
      withRequestIdentity(undefined, () => this.control.start());
  }
  private readonly credentials = new PlatformCredentials(
    controlPlane().database,
    hostStateDir,
  );
  private configurationTask?: Promise<oauth.Configuration>;
  private readonly flows = new Map<string, Flow>();
  private readonly enrolling = new Map<
    string,
    {
      state: string;
      controller: AbortController;
      error?: string;
      expiresAt: number;
    }
  >();
  private readonly validating = new Map<string, Promise<void>>();
  summary(): Connection | undefined {
    const row = controlPlane()
      .database.sql.prepare(
        "SELECT summary FROM platform_host_connection WHERE id='host'",
      )
      .get();
    return row ? JSON.parse(String(row.summary)) : undefined;
  }
  private key(): JWK {
    const row = controlPlane()
      .database.sql.prepare(
        "SELECT credentials FROM platform_host_connection WHERE id='host'",
      )
      .get();
    if (!row) throw new Error("尚未连接用户系统");
    return this.credentials.decode<JWK>(String(row.credentials), "host");
  }
  async configuration(): Promise<oauth.Configuration> {
    if (!this.configurationTask)
      this.configurationTask = (async () => {
        const connection = this.summary();
        if (!connection) throw new Error("尚未连接用户系统");
        const key = this.key(),
          config = await oauth.discovery(
            new URL(connection.issuer),
            connection.clientId,
            undefined,
            oauth.PrivateKeyJwt(
              {
                key: (await importJWK(key, "EdDSA")) as CryptoKey,
                kid: key.kid,
              },
              {
                // The published host contract and registered JWK use EdDSA.
                [oauth.modifyAssertion]: (header) => {
                  header.alg = "EdDSA";
                },
              },
            ),
            {
              timeout: 10,
              ...(new URL(connection.issuer).protocol === "http:"
                ? { execute: [oauth.allowInsecureRequests] }
                : {}),
            },
          );
        if (config.serverMetadata().issuer !== connection.issuer)
          throw new Error("用户系统身份不匹配");
        for (const endpoint of [
          "authorization_endpoint",
          "token_endpoint",
          "jwks_uri",
          "revocation_endpoint",
        ] as const) {
          const value = config.serverMetadata()[endpoint];
          if (typeof value === "string")
            trustedEndpoint(value, new URL(connection.issuer).origin);
        }
        return config;
      })().catch((e) => {
        this.configurationTask = undefined;
        throw e;
      });
    return this.configurationTask;
  }
  async beginEnrollment(address: string, baseUrl: string, name: string, checkAccess?: () => void) {
    if (!installation.commercial) throw new Error('Online account services are disabled');
    if (this.summary()) throw new Error("已连接用户系统，请先断开原连接");
    for (const [id, item] of this.enrolling)
      if (item.expiresAt < Date.now()) {
        item.controller.abort();
        this.enrolling.delete(id);
      }
    if ([...this.enrolling.values()].some((item) => item.state === "pending"))
      throw new Error("已有接入等待确认");
    const origin = accountOrigin(address),
      base = pinoryHostOrigin(baseUrl, origin.origin);
    const config = await oauth.discovery(
      new URL("/api/auth", origin),
      "pinory-native",
      undefined,
      oauth.None(),
      {
        timeout: 10,
        ...(origin.protocol === "http:"
          ? { execute: [oauth.allowInsecureRequests] }
          : {}),
      },
    );
    if (config.serverMetadata().issuer !== origin.origin + "/api/auth")
      throw new Error("用户系统身份不匹配");
    for (const field of [
      "device_authorization_endpoint",
      "token_endpoint",
      "jwks_uri",
    ] as const)
      trustedEndpoint(String(config.serverMetadata()[field]), origin.origin);
    const grant = await oauth.initiateDeviceAuthorization(config, {
      scope: "openid profile hosts:enroll",
      resource: origin.origin + "/api/v1",
    });
    const id = randomUUID(),
      item = {
        state: "pending",
        controller: new AbortController(),
        expiresAt: Date.now() + Math.min(grant.expires_in, 600) * 1000,
      };
    this.enrolling.set(id, item);
    const projects = controlPlane()
      .projects.list()
      .map((p) => ({ id: p.id, name: p.name }));
    void (async () => {
      let registered: { connection: Connection; key: JWK } | undefined;
      let effective = false;
      let accessToken: string | undefined;
      try {
        const token = await oauth.pollDeviceAuthorizationGrant(
          config,
          grant,
          undefined,
          { signal: item.controller.signal },
        );
        accessToken = token.access_token;
        const claims = token.claims();
        if (!claims?.sub) throw new Error("未取得管理员身份");
        const pair = await generateKeyPair("EdDSA", { extractable: true }),
          kid = randomUUID();
        const publicKey = {
            ...(await exportJWK(pair.publicKey)),
            kid,
            alg: "EdDSA",
            use: "sig",
          },
          privateKey = { ...(await exportJWK(pair.privateKey)), kid };
        const proof = await new SignJWT({ baseUrl: base.origin })
          .setProtectedHeader({ alg: "EdDSA", kid })
          .setSubject(claims.sub)
          .setAudience(origin.origin + "/api/v1")
          .setIssuedAt()
          .setExpirationTime("2m")
          .sign(pair.privateKey);
        checkAccess?.();
        const response = await fetch(
          new URL("/api/v1/integrations/hosts", origin),
          {
            method: "POST",
            redirect: "error",
            signal: AbortSignal.any([
              item.controller.signal,
              AbortSignal.timeout(15000),
            ]),
            headers: {
              authorization: "Bearer " + token.access_token,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              baseUrl: base.origin,
              name,
              publicKey,
              proof,
              projects,
            }),
          },
        );
        const result = await readServiceJson(response);
        if (!response.ok)
          throw new Error(result.error?.message ?? "接入登记失败");
        const connection = z
          .object({
            hostId: z.uuid(),
            clientId: z.string(),
            issuer: z.url(),
            resource: z.url(),
            name: z.string(),
          })
          .parse(result);
        registered = {
          connection: { ...connection, baseUrl: base.origin },
          key: privateKey,
        };
        if (
          connection.issuer !== origin.origin + "/api/auth" ||
          connection.resource !== origin.origin + "/api/v1"
        ) {
          registered = undefined;
          throw new Error("接入响应身份不匹配");
        }
        if (item.controller.signal.aborted) {
          item.controller.signal.throwIfAborted();
        }
        const caller = (
          await import("../request-identity.ts")
        ).currentRequestIdentity();
        if (caller) controlPlane().identity.assertAuthority(caller);
        checkAccess?.();
        controlPlane()
          .database.sql.prepare(
            "INSERT INTO platform_host_connection VALUES('host',?,?)",
          )
          .run(
            JSON.stringify({ ...connection, baseUrl: base.origin }),
            this.credentials.encrypt(JSON.stringify(privateKey), "host"),
          );
        effective = true;
        controlPlane().identity.revokeSessions();
        serviceAccounts().clearLocalAccounts();
        this.start();
        item.state = "connected";
      } catch (e) {
        if (registered && !effective)
          await this.remote(
            registered.connection,
            registered.key,
            "disconnect",
          );
        item.state = "failed";
        (item as { error?: string }).error =
          e instanceof Error ? e.message : "接入失败";
      } finally {
        if (accessToken)
          await oauth.tokenRevocation(config, accessToken).catch(() => {});
      }
    })();
    return {
      id,
      userCode: grant.user_code,
      verificationUrl: trustedEndpoint(
        grant.verification_uri_complete ?? grant.verification_uri,
        origin.origin,
      ).href,
      expiresAt: item.expiresAt,
      interval: grant.interval ?? 5,
    };
  }
  enrollment(id: string) {
    const item = this.enrolling.get(id);
    return item
      ? { state: item.state, error: item.error }
      : { state: "failed", error: "连接已过期" };
  }
  cancel(id: string) {
    this.enrolling.get(id)?.controller.abort();
    this.enrolling.delete(id);
  }
  loginInfo() {
    const connection = this.summary();
    return connection
      ? {
        name: connection.name,
        // The initiating page must set the login cookie on the registered callback origin.
        url: new URL("/platform/login", connection.baseUrl).href,
        systemsUrl: new URL("/?page=systems", connection.issuer).href,
      }
      : undefined;
  }
  async beginLogin(projectId?: string, recovery?: boolean, bot?: string, requireFreshLogin = false,exportOnly=false) {
    const connection = this.summary();
    if (!connection) throw new Error("此 Pinory 尚未连接用户系统");
    if (projectId && !controlPlane().projects.find(projectId))
      throw new Error("系统不存在");
    if(exportOnly && (!projectId || recovery || bot))throw new Error("无效的项目导出请求");
    for (const [id, flow] of this.flows)
      if (flow.expiresAt < Date.now()) this.flows.delete(id);
    if (this.flows.size >= 128) throw new Error("登录请求过多，请稍后重试");
    const id = randomUUID(),
      state = oauth.randomState(),
      nonce = oauth.randomNonce(),
      verifier = oauth.randomPKCECodeVerifier();
    this.flows.set(id, {
      exportOnly,
      state,
      nonce,
      verifier,
      projectId,
      recovery,
      bot,
      expiresAt: Date.now() + 600000,
    });
    const url = oauth.buildAuthorizationUrl(await this.configuration(), {
      redirect_uri: connection.baseUrl + "/platform/callback",
      ...(requireFreshLogin ? { prompt: "login" } : {}),
      scope: exportOnly?"openid systems:read":loginScope,
      resource: connection.resource,
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: await oauth.calculatePKCECodeChallenge(verifier),
    });
    return { id, url: url.href };
  }
  async completeLogin(
    url: URL,
    correlation: string | undefined,
    client?: SessionClient,
    onRecovery?: (recovery: boolean) => void,
  ) {
    const flow = correlation && this.flows.get(correlation);
    if (!flow || flow.expiresAt < Date.now() || url.searchParams.get("state") !== flow.state)
      throw new HostLoginError("expired", "登录已过期，请重新登录");
    onRecovery?.(flow.recovery === true);
    this.flows.delete(correlation!);
    const connection = this.summary()!;
    if (url.origin !== connection.baseUrl) throw new Error("登录回调地址无效");
    const config = await this.configuration();
    const token = await oauth.authorizationCodeGrant(
      config,
      url,
      {
        expectedState: flow.state,
        expectedNonce: flow.nonce,
        pkceCodeVerifier: flow.verifier,
        idTokenExpected: true,
      },
    );
    const claims = token.claims();
    if (!claims?.sub) throw new Error("账号服务未返回身份");
    if(flow.exportOnly && flow.projectId) {
      const endpoint=new URL(`/api/v1/systems/expired/${encodeURIComponent(flow.projectId)}/export`,connection.issuer);
      const response=await fetch(endpoint,{headers:{authorization:`Bearer ${token.access_token}`},
        redirect:"error",signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw new HostLoginError("not-assigned","项目不可导出");
      const grant=z.object({project:z.uuid(),origin:z.url()}).parse(await readServiceJson(response));
      if(grant.project!==flow.projectId || new URL(grant.origin).origin!==connection.baseUrl ||
        this.summary()?.clientId!==connection.clientId)throw new Error("项目授权已改变");
      return {exportProject:grant.project};
    }
    const [{assignments,access}, username] = await Promise.all([
      this.assignments(token.access_token),
      loginDisplayName(config, token.access_token, claims.sub, claims),
    ]);
    if (this.summary()?.clientId !== connection.clientId)
      throw new Error("账号系统连接已改变，请重新登录");
    if (
      !assignments.length ||
      (flow.projectId && !assignments.some((p) => p.id === flow.projectId))
    )
      throw new HostLoginError("not-assigned", "账号尚未分配此 Pinory 的系统，请联系管理员");
    const userId = createHash("sha256")
      .update(connection.issuer + "\n" + claims.sub)
      .digest("hex");
    const accountId = serviceAccounts().acceptLogin(
      connection.issuer,
      claims.sub,
      username,
      userId,
      {
        access: token.access_token,
        refresh: token.refresh_token,
        expiresAt: Date.now() + (token.expires_in ?? 300) * 1000,
        clientId: connection.clientId,
      },
    );
    const session = controlPlane().identity.createExternalSession(
      {
        userId,
        username,
        issuer: connection.issuer,
        subject: claims.sub,
        access,
        projectIds: assignments.map((p) => p.id),
        ownedProjectIds: assignments.filter(p => p.role === "owner").map(p => p.id),
      },
      (id) => this.credentials.encrypt(JSON.stringify({ accountId }), id),
      client,
    );
    await withRequestIdentity(
      { ...session.session, ownerSessionId: session.session.sessionId },
      () =>
        serviceAccounts()
          .discover(accountId)
          .catch(() => {}),
    );
    return { ...session, projectId: flow.projectId ?? assignments[0]!.id, bot: flow.bot };
  }
  private async assignments(token: string) {
    const connection = this.summary();
    if (!connection) throw new Error("用户系统已断开");
    const response = await fetch(
      new URL("/api/v1/systems/access", connection.issuer),
      {
        headers: { authorization: "Bearer " + token },
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      },
    ).catch(cause => { throw new AccessServiceUnavailable("Access check unavailable", { cause }); });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 408 || response.status === 429 || response.status >= 500) {
        throw new AccessServiceUnavailable("Access check unavailable");
      }
      throw new Error("无法确认系统访问权，请重新登录");
    }
    const exists=controlPlane().database.sql.prepare("SELECT 1 FROM projects WHERE id=?");
    return assignedAccess(await readServiceJson(response),connection.baseUrl,id=>!!exists.get(id));
  }
  async validate(session: OwnerSession) {
    if (session.provider !== "oidc") return;
    const row = controlPlane()
      .database.sql.prepare(
        "SELECT * FROM external_sessions WHERE id=? AND revoked_at IS NULL",
      )
      .get(session.sessionId);
    if (!row) throw new Error("登录会话已失效，请重新登录");
    if (!session.access || (session.access.validUntil!==undefined && session.access.validUntil<=Date.now())) {
      controlPlane().identity.revoke(session.sessionId);
      throw new Error("账号已到期");
    }
    if (Number(row.checked_at) > Date.now() - 60000) return;
    let task = this.validating.get(session.sessionId);
    if (!task) {
      task = withRequestIdentity(
        { ...session, ownerSessionId: session.sessionId },
        async () => {
          const { accountId } = this.credentials.decode<{ accountId: string }>(
            String(row.credentials),
            session.sessionId,
          );
          const token = await serviceAccounts().token(accountId);
          const stored = JSON.parse(String(row.identity)) as UserIdentity;
          const subject = stored.subject;
          const username = externalAccountDisplayName(stored.username, subject);
          const [{assignments,access}, profileName] = await Promise.all([
            this.assignments(token),
            !username && subject
              ? this.configuration()
                  .then(config => loginDisplayName(config, token, subject))
                  .catch(() => "")
              : "",
          ]);
          if (!assignments.length) throw new Error("系统访问权已撤销");
          if (JSON.stringify(stored.access)!==JSON.stringify(access)) throw new Error("账号访问策略已变更，请重新登录");
          controlPlane().identity.refreshExternalProjects(
            session.sessionId, assignments.map((p) => p.id), username || profileName, assignments.filter(p => p.role === "owner").map(p => p.id),
          );
        },
      )
        .catch((e) => {
          // A failed refresh blocks this request. Only a definitive rejection retires the login.
          if (!(e instanceof AccessServiceUnavailable || e instanceof AccountRenewalError && e.state === "offline")) {
            controlPlane().identity.revoke(session.sessionId);
          }
          throw e;
        })
        .finally(() => this.validating.delete(session.sessionId));
      this.validating.set(session.sessionId, task);
    }
    await task;
  }
  async disconnect() {
    const connection = this.summary();
    if (!connection) return { remoteDisconnected: true };
    const key = this.key();
    // Persist the intention before sending. If the remote acknowledgement is
    // lost, retry disconnect directly, including after a host restart; a disabled
    // remote host no longer accepts ordinary control requests.
    controlPlane()
      .database.sql.prepare(
        "UPDATE platform_host_connection SET summary=? WHERE id='host'",
      )
      .run(JSON.stringify({ ...connection, releasing: true }));
    this.onBotHostPolicyChanged?.();
    if (!(await this.remote(connection, key, "disconnect")))
      throw new Error("账号系统尚未确认解除接管，将自动重试");
    const plane=controlPlane();
    const bots=(await import('../bots/service.ts')).localBots;
    bots.abortManagedRuns();
    plane.database.transaction(()=>{
      removeManagedBots(plane.database.sql,plane.identity.ownerId);
      plane.database.sql.exec("DELETE FROM platform_host_connection");
      forgetHostSources();
      plane.identity.revokeSessions();
      serviceAccounts().clearManagedAccounts();
    });
    bots.onSourceProjectRemoved();
    this.control.stop();
    this.configurationTask = undefined;
    this.flows.clear();
    return { remoteDisconnected: true };
  }
  async syncProjects(): Promise<void> {
    const connection = this.summary();
    if (!connection) throw new Error("尚未连接用户系统");
    const projects = controlPlane()
      .projects.list()
      .map((project) => ({ id: project.id, name: project.name }));
    if (
      !(await this.remote(connection, this.key(), "systems", {
        projects,
        revision: Date.now(),
      }))
    )
      throw new Error("未能同步系统目录，请稍后重试");
  }
  private async remote(
    connection: Connection,
    key: JWK,
    action: "disconnect" | "systems",
    payload: Record<string, unknown> = {},
  ): Promise<boolean> {
    try {
      await this.signedRequest(connection, key, action, payload);
      return true;
    } catch {
      return false;
    }
  }
  private async controlRequest(
    action: "control" | "complete",
    payload: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown> {
    const connection = this.summary();
    if (!connection) throw new Error("账号系统已断开");
    if (action === "control" && connection.releasing)
      return { release: true, job: null };
    if (action !== "control") return this.signedRequest(connection, this.key(), action, payload, signal);
    const cacheScope=JSON.stringify(['managed',connection.issuer,connection.clientId]);
    const result = await this.signedRequest(connection, this.key(), action, {
      ...(connection.draining && {botDrain:managedBotDrain(controlPlane().database.sql,controlPlane().identity.ownerId)}),
      ...payload, downloadCache:await (async()=>{const {capacity,optOut}=(await import('./market-delivery.ts')).marketHost().cache.settings();return {capacity,optOut};})(),acceptBotHostStorage: true, botHostSettingsVersion: 3, acceptBotHosting: true, acceptHostAddress: true,
    }, signal);
    if (!signal.aborted && result && typeof result==="object" && "catalogRequest" in result && result.catalogRequest) {
      const request=z.object({projectId:z.string().max(160),request:z.uuid()}).parse(result.catalogRequest);
      const project=controlPlane().projects.find(request.projectId);
      const {deliveryCatalog}=await import("../apps/delivery.ts");
      await this.signedRequest(connection,this.key(),"complete",{
        appCatalog:{...request,apps:project?await deliveryCatalog(project.path):[]},
      },signal);
    }
    if (!signal.aborted && result && typeof result==='object' && 'draining' in result && result.draining===true) {
      const current=this.summary();
      if(current?.clientId===connection.clientId && !current.draining) controlPlane().database.sql.prepare("UPDATE platform_host_connection SET summary=? WHERE id='host'").run(JSON.stringify({...current,draining:true}));
      return result;
    }
    if (!signal.aborted && result && typeof result === "object" && "release" in result && result.release === false) {
      const previous = this.botHostingStatus(connection);
      if ("downloadSources" in result) {
        try { receiveHostSources(connection, result.downloadSources); }
        catch { console.warn("Invalid host download source policy; retaining the last confirmed policy"); }
      }
      const addressChanged = this.receiveAddress(connection, "baseUrl" in result ? result.baseUrl : undefined);
      if ("botHostingEnabled" in result && typeof result.botHostingEnabled === "boolean") {
        this.botHosting = { connection, status: result.botHostingEnabled ? "approved" : "unapproved", checkedAt: Date.now() };
      } else if (!("botHostingMarket" in result)) {
        this.botHosting = { connection, status: "legacy", checkedAt: Date.now() };
      } else if (result.botHostingMarket === null || typeof result.botHostingMarket === "string" && result.botHostingMarket.length > 0) {
        this.botHosting = { connection, status: result.botHostingMarket === null ? "unapproved" : "approved", checkedAt: Date.now() };
      } else {
        this.botHosting = undefined;
      }
      let capacityChanged = false;
      if ("botHostStorage" in result) {
          // Resource controls remain independent of marketplace transfer settings.
        try { capacityChanged = new BotHostPolicy(controlPlane().database.sql).receive(connection, result.botHostStorage); }
        catch { /* Bot storage settings must not interrupt project provisioning or its acknowledgement. */ }
      }
        if ('downloadCache' in result)await (await import('./market-delivery.ts')).applyCachePolicy(result.downloadCache,cacheScope).catch(()=>{});
        if (addressChanged || capacityChanged || previous !== this.botHostingStatus(connection)) this.onBotHostPolicyChanged?.();
    }
    return result;
  }
  private receiveAddress(connection: Connection, input: unknown): boolean {
    if (typeof input !== "string" || input === connection.baseUrl) return false;
    let baseUrl: string;
    try {
      baseUrl = pinoryHostOrigin(input, connection.issuer).origin;
    } catch {
      return false;
    }
    const current = this.summary();
    if (!current || current.releasing || current.clientId !== connection.clientId ||
        current.hostId !== connection.hostId || current.issuer !== connection.issuer ||
        current.baseUrl !== connection.baseUrl) return false;
    controlPlane().database.sql.prepare("UPDATE platform_host_connection SET summary=? WHERE id='host'")
      .run(JSON.stringify({ ...current, baseUrl }));
    return true;
  }
  async botUsage(payload: Record<string, unknown>, signal?: AbortSignal) {
    const connection = this.summary();
    if (!connection || connection.releasing) throw new Error("账号系统未连接");
    return this.signedRequest(connection, this.key(), "bot-usage", payload, signal);
  }
  /** One host proof and transport contract for directory, control, completion and release. */
  private async signedRequest(
    connection: Connection,
    key: JWK,
    action: "control" | "complete" | "disconnect" | "systems" | "bot-usage",
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const endpoint = `${connection.resource}/integrations/hosts/${connection.hostId}/${action}`;
    const proof = await new SignJWT(payload)
      .setProtectedHeader({
        alg: "EdDSA",
        kid: key.kid,
        typ: `pinory-host-${action}+jwt`,
      })
      .setIssuer(connection.clientId)
      .setSubject(connection.clientId)
      .setAudience(endpoint)
      .setJti(randomUUID())
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(await importJWK(key, "EdDSA"));
    const response = await fetch(endpoint, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([
        AbortSignal.timeout(10000),
        ...(signal ? [signal] : []),
      ]),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proof }),
    });
    const result = await readServiceJson(response);
    if (!response.ok)
      throw new HostIntegrationError(response.status, result.error?.message ?? "账号系统连接失败", result.error?.code);
    return result;
  }
  async close() {
    for (const item of this.enrolling.values()) item.controller.abort();
    this.enrolling.clear();
    this.flows.clear();
    await this.control.close();
  }
}
export class HostIntegrationError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) { super(message); this.status = status; this.code = code; }
}
let instance: HostConnection | undefined;
export const hostConnection = () => (instance ??= new HostConnection());
