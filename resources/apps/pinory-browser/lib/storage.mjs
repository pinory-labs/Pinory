import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isIP } from "node:net";
import { randomInt } from "node:crypto";
import { basename, dirname, isAbsolute, join, posix, relative, win32 } from "node:path";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { paths } from "./paths.mjs";
import { normalizeCredentialFreeProxy } from "./proxy-gateway.mjs";
import { extensionDataSearchScopes } from "../../../extension-runtime/extension-data.ts";

const accountIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const sessionNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const spoofingSurfaces = new Set(["font", "audio", "canvas", "clientrects", "gpu"]);
export const DEFAULT_VIEWPORT = Object.freeze({ width: 1920, height: 1080 });
const viewportBounds = Object.freeze({ minWidth: 320, maxWidth: 7680, minHeight: 240, maxHeight: 4320 });

export function ensureDataDirs() {
  for (const dir of [paths.dataRoot, paths.workflowsDir, paths.workflowRunsDir, paths.jobsDir, paths.locksDir, paths.profileLocksDir, paths.controlDir, paths.profilesDir, paths.artifactsDir, paths.downloadsDir]) {
    mkdirSync(dir, { recursive: true });
  }
}

export function readJson(file, fallback) {
  try {
    if (!existsSync(file)) return structuredClone(fallback);
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return structuredClone(fallback);
  }
}

export function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      renameSync(temp, file);
      return;
    } catch (error) {
      lastError = error;
      if (!(["EPERM", "EBUSY", "EACCES"].includes(error.code)) || attempt === 7) break;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 + attempt * 25);
    }
  }
  rmSync(temp, { force: true });
  throw lastError;
}

export function readAccounts(scope = "project") {
  const normalizedScope = accountScope(scope);
  const value = readJson(accountPaths(normalizedScope).accountsFile, { version: 1, revision: 0, accounts: {} });
  return value && typeof value === "object" && value.accounts && typeof value.accounts === "object"
    ? { ...value, scope: normalizedScope, version: 1, revision: Number.isInteger(value.revision) ? value.revision : 0 }
    : { scope: normalizedScope, version: 1, revision: 0, accounts: {} };
}

export function saveAccount(input, scope = input?.accountScope ?? "project") {
  const normalizedScope = accountScope(scope);
  assertAccountWritable(normalizedScope);
  const scopedPaths = accountPaths(normalizedScope);
  return withDataLock(scopedPaths.accountsLockDir, `${normalizedScope} account registry`, () => {
    const registry = readAccounts(normalizedScope);
    const accountId = String(input?.accountId ?? input?.id ?? "").trim();
    const existing = registry.accounts[accountId] ?? {};
    let account;
    try { account = normalizeAccount({ ...existing, ...input, accountId, createdAt: existing.createdAt ?? input?.createdAt }); }
    catch (error) { throw Object.assign(error, { code: "BROWSER_ACCOUNT_INVALID" }); }
    registry.accounts[account.id] = account;
    registry.revision += 1;
    writeJson(scopedPaths.accountsFile, registry);
    return { ...account, accountScope: normalizedScope };
  });
}

export function deleteAccount(accountId, scope = "project") {
  const normalizedScope = accountScope(scope);
  assertAccountWritable(normalizedScope);
  const scopedPaths = accountPaths(normalizedScope);
  assertAccountId(accountId);
  return withDataLock(scopedPaths.accountsLockDir, `${normalizedScope} account registry`, () => {
    const registry = readAccounts(normalizedScope);
    const existing = registry.accounts[accountId];
    if (!existing) return false;
    delete registry.accounts[accountId];
    registry.revision += 1;
    writeJson(scopedPaths.accountsFile, registry);
    return true;
  });
}

export function getAccount(accountId, scope = "project") {
  const normalizedScope = accountScope(scope);
  assertAccountId(accountId);
  const account = readAccounts(normalizedScope).accounts[accountId] ?? null;
  return account ? { ...account, accountScope: normalizedScope } : null;
}

/**
 * Read an account using the extension data precedence. An omitted scope means
 * project first, then global; an explicit scope remains strict. The returned
 * account always carries the layer that actually supplied it so profile,
 * locking, and runtime persistence stay in that layer.
 */
export function findAccount(accountId, scope) {
  assertAccountId(accountId);
  const data = { project: paths.dataRoot, global: paths.globalDataRoot };
  for (const matchedScope of extensionDataSearchScopes(data, scope)) {
    const account = readAccounts(matchedScope).accounts[accountId];
    if (account) return { ...account, accountScope: matchedScope };
  }
  return null;
}

export function requireAccount(accountId, scope) {
  const account = findAccount(accountId, scope);
  if (account) return account;
  const searchedScopes = extensionDataSearchScopes({ project: paths.dataRoot, global: paths.globalDataRoot }, scope);
  throw Object.assign(new Error(`${scope ? `${scope} ` : ""}browser account is not configured: ${accountId}`), {
    code: "BROWSER_ACCOUNT_NOT_CONFIGURED",
    accountLookup: { accountId, requestedScope: scope ?? null, searchedScopes }
  });
}

/** List the visible identities using the same precedence as launch. */
export function listAccounts(scope, includeShadowed = false) {
  const accounts = new Map();
  for (const matchedScope of extensionDataSearchScopes({ project: paths.dataRoot, global: paths.globalDataRoot }, scope)) {
    for (const account of Object.values(readAccounts(matchedScope).accounts)) {
      const key = includeShadowed ? `${matchedScope}:${account.id}` : account.id;
      if (!accounts.has(key)) accounts.set(key, { ...account, accountScope: matchedScope });
    }
  }
  return [...accounts.values()];
}

export function normalizeAccount(input) {
  if (!input || typeof input !== "object") throw new Error("account must be an object");
  const id = String(input.accountId ?? input.id ?? "").trim();
  assertAccountId(id);
  const mode = input.mode ?? "fingerprint";
  if (!["chrome", "fingerprint", "obscura"].includes(mode)) throw new Error("Unknown browser mode");
  const seed = mode !== "chrome" ? normalizeSeed(input.fingerprintSeed === undefined ? randomInt(0x100000000) : input.fingerprintSeed) : undefined;
  const obscuraProfile = mode === "obscura" ? input.obscuraProfile ?? undefined : undefined;
  if (obscuraProfile !== undefined && obscuraProfile !== "rotate" && (!Number.isInteger(obscuraProfile) || obscuraProfile < 0 || obscuraProfile > 7)) throw new Error("Obscura profile must be 0 to 7, rotate, or null");
  const obscura = mode === "obscura" ? normalizeObscuraSettings(input) : {};
  const proxyServerValue = optionalString(input.proxyServer);
  const proxyServer = proxyServerValue ? normalizeCredentialFreeProxy(proxyServerValue) : undefined;
  const proxyRef = optionalString(input.proxyRef);
  if (proxyRef && !/^[A-Z][A-Z0-9_]{0,127}$/.test(proxyRef)) {
    throw new Error("proxyRef must be an uppercase environment variable name");
  }
  const profileName = optionalString(input.profileName) ?? id;
  assertSafeSegment(profileName, "profileName");
  const gpuMode = input.gpuMode === "real" ? "real" : "seed";
  const interactionMode = input.interactionMode === "direct" ? "direct" : "humanized";
  const viewport = normalizeViewport(input.viewport);
  const fingerprintPlatform = optionalString(input.fingerprintPlatform);
  if (fingerprintPlatform && !["windows", "linux", "macos"].includes(fingerprintPlatform)) throw Object.assign(new Error("fingerprintPlatform 必须为 windows、linux 或 macos"), { code: "BROWSER_ACCOUNT_INVALID" });
  const hardwareConcurrency = input.hardwareConcurrency ?? undefined;
  if (hardwareConcurrency !== undefined && (!Number.isInteger(hardwareConcurrency) || hardwareConcurrency < 1 || hardwareConcurrency > 256)) throw Object.assign(new Error("hardwareConcurrency 必须为 1–256 的整数"), { code: "BROWSER_ACCOUNT_INVALID" });
  return compactObject({
    id,
    mode,
    profileName,
    fingerprintSeed: seed,
    obscuraProfile,
    ...obscura,
    fingerprintPlatform,
    hardwareConcurrency,
    fingerprintReference: normalizeFingerprintReference(input.fingerprintReference),
    browserPath: optionalString(input.browserPath),
    proxyServer,
    proxyRef,
    timezone: optionalString(input.timezone),
    locale: mode === "obscura" ? undefined : optionalString(input.locale) ?? "en-US",
    gpuMode,
    disableSpoofing: normalizeSpoofingSurfaces(input.disableSpoofing ?? (mode === "fingerprint" ? ["canvas"] : [])),
    interactionMode,
    viewport,
    allowedDomains: normalizeDomains(input.allowedDomains),
    createdAt: typeof input.createdAt === "string" ? input.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString()
  });
}

function normalizeObscuraSettings(input) {
  const { obscuraStealth = true, obscuraPlatform, obscuraUserAgent, obscuraGeolocation } = input;
  if (typeof obscuraStealth !== "boolean") throw new Error("obscuraStealth must be a boolean");
  if (obscuraPlatform != null && !["host", "windows", "macos", "linux"].includes(obscuraPlatform)) throw new Error("Invalid Obscura platform");
  if (obscuraUserAgent != null && (typeof obscuraUserAgent !== "string" || !/^[\x20-\x7e]{1,512}$/.test(obscuraUserAgent)))
    throw new Error("Obscura User-Agent must be a single printable ASCII header, at most 512 characters");
  if (obscuraGeolocation != null) {
    const { latitude, longitude } = obscuraGeolocation;
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180)
      throw new Error("Obscura location requires latitude (-90 to 90) and longitude (-180 to 180)");
  }
  return { obscuraStealth, obscuraPlatform: obscuraPlatform ?? undefined, obscuraUserAgent: obscuraUserAgent?.trim() || undefined,
    obscuraGeolocation: obscuraGeolocation == null ? undefined : { latitude: obscuraGeolocation.latitude, longitude: obscuraGeolocation.longitude } };
}

export function normalizeViewport(value) {
  if (value === undefined || value === null) return { ...DEFAULT_VIEWPORT };
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("viewport must be an object with width and height");
  const { width, height } = value;
  if (!Number.isInteger(width) || width < viewportBounds.minWidth || width > viewportBounds.maxWidth) {
    throw new Error(`viewport.width must be an integer from ${viewportBounds.minWidth} to ${viewportBounds.maxWidth}`);
  }
  if (!Number.isInteger(height) || height < viewportBounds.minHeight || height > viewportBounds.maxHeight) {
    throw new Error(`viewport.height must be an integer from ${viewportBounds.minHeight} to ${viewportBounds.maxHeight}`);
  }
  return { width, height };
}

export function assertAccountId(value) {
  if (!accountIdPattern.test(String(value ?? ""))) throw new Error("invalid accountId");
}

export function assertSessionName(value) {
  if (!sessionNamePattern.test(String(value ?? ""))) throw new Error("invalid session name");
}

export function accountProfileDir(account, scope = account?.accountScope ?? "project") {
  assertSafeSegment(account.profileName, "profileName");
  return join(accountPaths(accountScope(scope)).profilesDir, account.profileName);
}

export function accountProfileLocksDir(scope = "project") {
  return accountPaths(accountScope(scope)).profileLocksDir;
}

export function accountScope(value) {
  if (value === undefined || value === null || value === "") return "project";
  if (value !== "project" && value !== "global") throw new Error("accountScope must be project or global");
  return value;
}

function accountPaths(scope) {
  if (scope === "global" && !paths.globalDataRoot) throw new Error("Global browser data is unavailable in this execution context");
  return scope === "global"
    ? { accountsFile: paths.globalAccountsFile, accountsLockDir: paths.globalAccountsLockDir, profilesDir: paths.globalProfilesDir, profileLocksDir: paths.globalProfileLocksDir }
    : { accountsFile: paths.accountsFile, accountsLockDir: paths.accountsLockDir, profilesDir: paths.profilesDir, profileLocksDir: paths.profileLocksDir };
}

function assertAccountWritable(scope) {
  if (scope === "global" && process.env.PINORY_BROWSER_GLOBAL_ACCOUNT_WRITE_ALLOWED === "0") {
    throw Object.assign(new Error("当前项目只能使用全局浏览器账号；创建、修改或删除全局账号需要本机模式权限。可创建项目账号。"), { code: "BROWSER_GLOBAL_ACCOUNT_READ_ONLY" });
  }
}

export function workflowPath(name) {
  const slug = slugify(name);
  return join(paths.workflowsDir, `${slug}.json`);
}

export function listWorkflows() {
  ensureDataDirs();
  const workflows = new Map();
  for (const dir of [paths.workflowsDir, paths.sourceWorkflowsDir]) {
    if (!dir || !existsSync(dir)) continue;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json") || workflows.has(entry.name)) continue;
      const item = readJson(join(dir, entry.name), null);
      if (item) workflows.set(entry.name, item);
    }
  }
  return [...workflows.values()]
    .map((item) => ({ name: item.name, slug: item.slug, actionCount: item.actions?.length ?? 0, updatedAt: item.updatedAt }));
}

export function saveWorkflow(workflow) {
  const slug = slugify(workflow.name);
  const normalized = { ...workflow, slug, updatedAt: new Date().toISOString() };
  writeJson(join(paths.workflowsDir, `${slug}.json`), normalized);
  return normalized;
}

export function getWorkflow(name) {
  const path = workflowPath(name);
  return readJson(path, null) ?? (paths.sourceWorkflowsDir ? readJson(join(paths.sourceWorkflowsDir, `${slugify(name)}.json`), null) : null);
}

export function deleteWorkflow(name) {
  const file = workflowPath(name);
  if (!existsSync(file)) return false;
  rmSync(file, { force: true });
  return true;
}

export function listWorkflowRuns() {
  ensureDataDirs();
  return readdirSync(paths.workflowRunsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => readJson(join(paths.workflowRunsDir, entry.name), null))
    .filter(Boolean)
    .sort((left, right) => String(right.startedAt).localeCompare(String(left.startedAt)))
    .slice(0, 100)
    .map((run) => ({ runId: run.runId, workflow: run.workflow, status: run.status, startedAt: run.startedAt, endedAt: run.endedAt, completedSteps: run.completedSteps ?? 0, totalSteps: run.totalSteps ?? 0 }));
}

export function getWorkflowRun(runId) {
  assertRunId(runId);
  return readJson(join(paths.workflowRunsDir, `${runId}.json`), null);
}

export function saveWorkflowRun(run) {
  assertRunId(run?.runId);
  writeJson(join(paths.workflowRunsDir, `${run.runId}.json`), run);
  return run;
}

export function pruneWorkflowRuns({ maxAgeDays = 30, maxFiles = 200 } = {}) {
  ensureDataDirs();
  const cutoff = Date.now() - Math.max(1, Number(maxAgeDays) || 30) * 86400000;
  const entries = readdirSync(paths.workflowRunsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => ({ entry, run: readJson(join(paths.workflowRunsDir, entry.name), null) }))
    .filter((item) => item.run)
    .sort((left, right) => String(right.run.startedAt).localeCompare(String(left.run.startedAt)));
  let removed = 0;
  for (const [index, item] of entries.entries()) {
    const endedAt = Date.parse(item.run.endedAt ?? item.run.startedAt ?? 0);
    if (index < maxFiles && (!Number.isFinite(endedAt) || endedAt >= cutoff || item.run.status === "running" || item.run.status === "waiting_for_user")) continue;
    rmSync(join(paths.workflowRunsDir, item.entry.name), { force: true });
    removed += 1;
  }
  return { removed, retained: entries.length - removed };
}

export function removePath(path) {
  rmSync(path, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
}

export function withDataLock(lockPath, label, action, options = {}) {
  const lock = acquireDirectoryLock(lockPath, { label, ...options });
  try {
    return action();
  } finally {
    lock.release();
  }
}

export function slugify(value) {
  const slug = String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!slug) throw new Error("name must contain an ASCII letter or number");
  return slug;
}

export function safeArtifactPath(fileName) {
  ensureDataDirs();
  const name = basename(String(fileName || `screenshot-${Date.now()}.png`));
  return join(paths.artifactsDir, name.endsWith(".png") ? name : `${name}.png`);
}

export function isInside(root, target) {
  const pathApi = pathFlavor(root, target);
  const normalizedRoot = pathApi.resolve(String(root));
  const normalizedTarget = pathApi.resolve(String(target));
  const comparisonRoot = pathApi === win32 ? normalizedRoot.toLowerCase() : normalizedRoot;
  const comparisonTarget = pathApi === win32 ? normalizedTarget.toLowerCase() : normalizedTarget;
  const child = pathApi.relative(comparisonRoot, comparisonTarget);
  return child === "" || (!child.startsWith("..") && !isAbsolute(child));
}

function pathFlavor(...values) {
  return values.some((value) => /^[a-zA-Z]:[\\/]/.test(String(value ?? "")) || String(value ?? "").includes("\\")) ? win32 : posix;
}

function assertRunId(value) {
  if (!/^[a-f0-9]{32}$/.test(String(value ?? ""))) throw new Error("invalid workflow runId");
}

function normalizeSeed(value) {
  const number = value;
  if (!Number.isInteger(number) || number < 0 || number > 0xffffffff) {
    throw Object.assign(new Error("fingerprintSeed 必须是 0–4294967295 的整数；新建账号可省略以自动生成，修改账号可省略以保留原值。"), { code: "BROWSER_ACCOUNT_INVALID" });
  }
  return number;
}

function normalizeFingerprintReference(value) {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("fingerprintReference must be a reference object or null");
  const text = (value, limit) => {
    if (typeof value !== "string" || value.length > limit) throw new Error("fingerprintReference contains an invalid or oversized string");
    return value;
  };
  const integer = value => {
    if (!Number.isSafeInteger(value) || value < 0 || value > 0x40000000) throw new Error("fingerprintReference contains an invalid integer");
    return value;
  };
  const canvas = value.canvas == null ? null : { probe: text(value.canvas.probe, 32), hash: text(value.canvas.hash, 64), length: integer(value.canvas.length) };
  const webgl = value.webgl == null ? null : { version: text(value.webgl.version, 256), vendor: text(value.webgl.vendor, 512), renderer: text(value.webgl.renderer, 1024),
    extensionCount: integer(value.webgl.extensionCount), maxTextureSize: integer(value.webgl.maxTextureSize) };
  return { platform: text(value.platform, 128), capturedAt: text(value.capturedAt, 32), canvas, webgl };
}

function normalizeSpoofingSurfaces(value) {
  if (!Array.isArray(value)) return [];
  const result = [...new Set(value.map((item) => String(item).trim().toLowerCase()).filter(Boolean))];
  for (const surface of result) {
    if (!spoofingSurfaces.has(surface)) throw new Error(`unsupported disableSpoofing value: ${surface}`);
  }
  return result;
}

function normalizeDomains(value) {
  if (!Array.isArray(value)) return [];
  const domains = value.map((item) => normalizeDomain(item)).filter(Boolean);
  return [...new Set(domains)].slice(0, 100);
}

function normalizeDomain(value) {
  const domain = String(value ?? "").trim().toLowerCase();
  if (!domain) return "";
  if (domain === "localhost" || isIP(domain)) return domain;
  if (domain.length > 253 || !domain.includes(".")) throw new Error(`invalid allowed domain: ${domain}`);
  const labels = domain.split(".");
  if (labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error(`invalid allowed domain: ${domain}`);
  }
  return domain;
}

function optionalString(value) {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function assertSafeSegment(value, label) {
  if (!accountIdPattern.test(String(value ?? ""))) throw new Error(`invalid ${label}`);
}

function compactObject(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}
