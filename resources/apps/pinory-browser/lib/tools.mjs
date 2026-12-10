import { randomUUID } from "node:crypto";
import { BrowserManager } from "./browser-manager.mjs";
import { fingerprintCanvasIssue } from "./runtime-diagnostics.mjs";
import { probeCanvasConsistency } from "./canvas-consistency.mjs";
import { fingerprintVersion, installFingerprintChromium } from "./fingerprint-installer.mjs";
import { installManagedChromium } from "./managed-chromium.mjs";
import { probeIdentity, searchFingerprintSeeds } from "./identity.mjs";
import {
  click,
  doubleClick,
  dragDrop,
  hover,
  pressKey,
  rightClick,
  screenshot,
  scroll,
  scrollIntoView,
  selectOption,
  setChecked,
  state,
  typeText,
  uploadFile,
  waitFor
} from "./interactions.mjs";
import { JobManager } from "./jobs.mjs";
import { enrichToolError } from "./error-report.mjs";
import { probeWorkflowLocator } from "./workflow-runner.mjs";
import { WORKFLOW_HASH_ALGORITHM } from "./workflow-schema.mjs";
import { acquireSecretLease, assertSecretBrokerAvailable, createTaskSecretResolver, normalizeSecretField, normalizeSecretRef, redactSensitiveError } from "./secret-broker-client.mjs";
import { readSecretOrigin } from "./secret-origin.mjs";
import { deleteAccount, getAccount, listAccounts, normalizeAccount, requireAccount, saveAccount } from "./storage.mjs";
import {
  exportWorkflowSkill,
  importWorkflowSkill,
  inspectWorkflowSkill,
  promoteTrace,
  replayWorkflow,
  resumeWorkflow,
  startRecording,
  stopRecording,
  workflowDelete,
  workflowDryRun,
  workflowGet,
  workflowList,
  workflowRun,
  workflowReplaySummary,
  workflowRuns,
  workflowSave,
  workflowTrace,
  workflowValidate
} from "./workflow.mjs";

export const manager = new BrowserManager();
export const jobs = new JobManager();
const openingSessions = new Set();

const objectSchema = (properties, required = []) => ({ type: "object", additionalProperties: false, properties, ...(required.length ? { required } : {}) });
const sessionProperty = { type: "string", description: "Browser session name, unique within the calling Agent conversation. Other conversations may reuse the same name." };
const confirmProperty = { type: "boolean", description: "Explicit user confirmation for a sensitive operation." };
const accountScopeProperty = { type: "string", enum: ["project", "global"], description: "Account/Profile storage layer, independent of host or container execution. Omit to search available layers project first, then global. An explicit scope is strict; do not add one when the task or Skill omits it." };
const accountWriteScopeProperty = { type: "string", enum: ["project", "global"], description: "Account/Profile storage layer to modify. Omit for project; global must be explicit. Independent of host or container execution." };
const viewportProperty = {
  type: "object",
  additionalProperties: false,
  description: "浏览器窗口尺寸（宽、高），单位为像素。",
  required: ["width", "height"],
  properties: {
    width: { type: "integer", minimum: 320, maximum: 7680 },
    height: { type: "integer", minimum: 240, maximum: 4320 }
  }
};
const secretRefProperty = {
  type: "object",
  additionalProperties: false,
  description: "Provider-backed SecretRef resolved only for this confirmed input action.",
  required: ["source", "provider", "id"],
  properties: {
    source: { type: "string", const: "provider" },
    provider: { type: "string" },
    id: { type: "string" }
  }
};
const canonicalWorkflowHashProperty = {
  type: "string",
  description: "Required canonical 64-character lowercase SHA-256 hash of the validated parsed workflow serialized with recursively sorted object keys (stable-json-v1). This is NOT the SHA-256 of raw file bytes. Obtain it from workflow_skill_inspect or workflow_export_skill and pass it unchanged."
};

export const tools = [
  {
    name: "browser_environment",
    description: "Diagnose installed browsers, execution paths and live sessions. Use for troubleshooting or finding a specific session; ordinary browser_open does not require this check.",
    inputSchema: objectSchema({})
  },
  {
    name: "browser_identity_probe",
    description: "Inspect the active browser identity locally and compare CPU, memory, locale, timezone, Canvas, WebGL, screen, UA, and automation signals without contacting a detection website.",
    inputSchema: objectSchema({ session: sessionProperty }, ["session"])
  },
  {
    name: "fingerprint_seed_search",
    description: "Evaluate up to eight fingerprint seeds against an ephemeral 127.0.0.1 calibration page, rank host consistency locally, and remove every temporary account and profile afterward. Runs as a persistent background job by default.",
    inputSchema: objectSchema({
      count: { type: "integer", minimum: 1, maximum: 8, default: 5 },
      startSeed: { type: "integer", minimum: 0, maximum: 4294967295 },
      timezone: { type: "string", default: "Asia/Shanghai" },
      locale: { type: "string", default: "zh-CN" },
      gpuMode: { type: "string", enum: ["seed", "real"], default: "real" },
      background: { type: "boolean", default: true, description: "Set false only when a synchronous result is required." },
      confirm: confirmProperty
    }, ["confirm"])
  },
  {
    name: "canvas_consistency_probe",
    description: "Compare real and spoofed Canvas behavior only on an ephemeral 127.0.0.1 page across repeated draws, reloads, browser restarts, PNG APIs, iframe, OffscreenCanvas, and Worker contexts. Runs as a persistent background job by default.",
    inputSchema: objectSchema({
      fingerprintSeed: { type: "integer", minimum: 0, maximum: 4294967295, description: "Seed to test. Defaults to the saved default fingerprint identity." },
      restarts: { type: "integer", minimum: 1, maximum: 3, default: 2 },
      timezone: { type: "string", default: "Asia/Shanghai" },
      locale: { type: "string", default: "zh-CN" },
      gpuMode: { type: "string", enum: ["seed", "real"], default: "real" },
      background: { type: "boolean", default: true, description: "Set false only when a synchronous result is required." },
      confirm: confirmProperty
    }, ["confirm"])
  },
  {
    name: "browser_job_status",
    description: "Inspect a persistent browser diagnostic job. Completed results are returned only when includeResult=true.",
    inputSchema: objectSchema({ jobId: { type: "string" }, includeResult: { type: "boolean", default: false } }, ["jobId"])
  },
  {
    name: "browser_job_list",
    description: "List recent persistent browser diagnostic jobs without including large results.",
    inputSchema: objectSchema({})
  },
  {
    name: "browser_job_cancel",
    description: "Cancel a running browser diagnostic job. Temporary browser data is still cleaned up.",
    inputSchema: objectSchema({ jobId: { type: "string" }, confirm: confirmProperty }, ["jobId", "confirm"])
  },
  {
    name: "account_list",
    description: "List configured browser identities for account selection or management. Not a prerequisite for opening a URL: browser_open resolves the configured default. Omit accountScope for project-first layered lookup; an explicit scope lists only that layer.",
    inputSchema: objectSchema({ accountScope: accountScopeProperty, includeShadowed: { type: "boolean", default: false, description: "Account management only: include same-ID global accounts hidden by a project account." } })
  },
  {
    name: "account_save",
    description: "Create or update a fixed browser identity and default viewport. The user independently chooses real runtime GPU/Canvas or seed spoofing; no strategy guarantees website acceptance. fingerprintReference stores a client probe for comparison only, not a rendering override. Proxy credentials come only from the uppercase environment variable named by proxyRef through a loopback gateway.",
    inputSchema: objectSchema({
      accountId: { type: "string" },
      accountScope: accountWriteScopeProperty,
      mode: { type: "string", enum: ["chrome", "fingerprint", "obscura"] },
      obscuraProfile: { enum: [0, 1, 2, 3, 4, 5, 6, 7, "rotate", null], description: "Pin a built-in Obscura 0.2.9 profile, rotate per browser context, or use the fixed engine default (null)." },
      obscuraStealth: { type: "boolean", description: "Use Obscura's native stealth mode (default true)." },
      obscuraPlatform: { type: ["string", "null"], enum: ["host", "windows", "macos", "linux", null] },
      obscuraUserAgent: { type: ["string", "null"], minLength: 1, maxLength: 512 },
      obscuraGeolocation: { type: ["object", "null"], additionalProperties: false, required: ["latitude", "longitude"],
        properties: { latitude: { type: "number", minimum: -90, maximum: 90 }, longitude: { type: "number", minimum: -180, maximum: 180 } } },
      profileName: { type: "string" },
      fingerprintSeed: { type: "integer", minimum: 0, maximum: 4294967295, description: "Omit on creation to generate and persist a random seed. Omit on update to preserve the existing identity. Seed search is optional and is not needed to create an account." },
      fingerprintPlatform: { type: ["string", "null"], enum: ["windows", "linux", "macos", null], description: "Fingerprint identity OS, independent of the execution OS. Null resets to the execution OS; omission preserves an existing value." },
      hardwareConcurrency: { type: ["integer", "null"], minimum: 1, maximum: 256, description: "Fingerprint CPU core count. Null resets to seed-derived values; omission preserves an existing value." },
      browserPath: { type: "string" },
      proxyServer: { type: "string", description: "Credential-free HTTP, HTTPS, SOCKS4, or SOCKS5 proxy URL." },
      proxyRef: { type: "string", description: "Uppercase environment variable containing an HTTP(S) authenticated proxy URL or a credential-free supported proxy URL. Missing references fail closed." },
      timezone: { type: "string" },
      locale: { type: "string" },
      gpuMode: { type: "string", enum: ["seed", "real"], description: "seed uses fingerprint spoofing; real exposes the browser execution machine's actual GPU, which may differ from the visiting client." },
      fingerprintReference: { type: ["object", "null"], description: "Optional client rendering reference, not an imported GPU/Canvas identity. Omit to preserve, null to clear.", additionalProperties: false,
        properties: { platform: { type: "string", maxLength: 128 }, capturedAt: { type: "string", maxLength: 32 },
          canvas: { type: ["object", "null"], additionalProperties: false, properties: { probe: { type: "string", maxLength: 32 }, hash: { type: "string", maxLength: 64 }, length: { type: "integer", minimum: 0, maximum: 1073741824 } }, required: ["probe", "hash", "length"] },
          webgl: { type: ["object", "null"], additionalProperties: false, properties: { version: { type: "string", maxLength: 256 }, vendor: { type: "string", maxLength: 512 }, renderer: { type: "string", maxLength: 1024 }, extensionCount: { type: "integer", minimum: 0, maximum: 1073741824 }, maxTextureSize: { type: "integer", minimum: 0, maximum: 1073741824 } }, required: ["version", "vendor", "renderer", "extensionCount", "maxTextureSize"] } },
        required: ["platform", "capturedAt"] },
      interactionMode: { type: "string", enum: ["humanized", "direct"], default: "humanized" },
      viewport: { ...viewportProperty, description: "账号保存的默认窗口尺寸；省略时新账号使用 1920×1080，更新账号保留原值。不调整正在运行的浏览器窗口。" },
      disableSpoofing: {
        type: "array",
        uniqueItems: true,
        items: { type: "string", enum: ["font", "audio", "canvas", "clientrects", "gpu"] },
        description: "Surfaces to leave real on the execution machine. Omit on creation for real Canvas; omit on update to preserve settings. Explicit [] enables Canvas spoofing with a known crash risk in the pinned engine."
      },
      allowedDomains: { type: "array", uniqueItems: true, items: { type: "string" }, description: "Exact hostnames whose subdomains are also allowed. Empty or omitted means unrestricted; use a non-empty list for sensitive accounts. Wildcards, URLs, ports, and top-level suffixes are rejected." },
      confirm: confirmProperty
    }, ["accountId", "mode", "confirm"])
  },
  {
    name: "account_delete",
    description: "Delete an account registry entry. Browser profile data is retained unless removed manually.",
    inputSchema: objectSchema({ accountId: { type: "string" }, accountScope: accountWriteScopeProperty, confirm: confirmProperty }, ["accountId", "confirm"])
  },
  {
    name: "fingerprint_install",
    description: `Install or update fingerprint-chromium to the App-pinned ${fingerprintVersion} in shared runtime with SHA-256 verification; reuse an already matching program. Requires local mode, runtime write and download permission. Isolated projects cannot install or update through this tool; confirm=true alone grants no permission.`,
    inputSchema: objectSchema({ confirm: confirmProperty }, ["confirm"])
  },
  {
    name: "browser_install",
    description: "Explicitly check Google's official Stable channel and install/update Chrome for Testing (Chromium engine) in shared runtime, independently of Playwright. Reuse an already matching program; keep active browser tasks on their original version. Does not update system Google Chrome. Requires local mode, runtime write and download permission; isolated projects cannot install/update. Launch and environment inspection never check updates or download.",
    inputSchema: objectSchema({ confirm: confirmProperty }, ["confirm"])
  },
  {
    name: "browser_launch",
    description: "Launch or share an installed browser without downloading or updating it. Sessions using the same account/Profile share one browser process and own separate tabs. Omit headed and viewport to reuse the running browser's settings; explicit conflicting settings return named differences without restarting other tasks. Repeating the same caller-owned session returns reused=true without navigation; use browser_open to navigate. Omit accountScope unless the task explicitly selects a storage layer: lookup is project first, then available global data, independent of execution mode. With no accountId or mode, use configured account default. mode=chrome selects configured browserPath, then managed Chromium, then system Chrome/Chromium. Missing programs require an authorized browser_install or fingerprint_install. Use browser_connect with cdpUrl for external browsers.",
    inputSchema: objectSchema({
      session: sessionProperty,
      accountId: { type: "string" },
      accountScope: accountScopeProperty,
      mode: { type: "string", enum: ["chrome", "fingerprint", "obscura"] },
      url: { type: "string" },
      headed: { type: "boolean", description: "省略时优先沿用同 Profile 已运行浏览器的模式；首次启动时 Windows 默认有头，Linux/Docker 按显示环境选择。显式 true/false 为启动要求，与已运行模式冲突时返回具体差异，不关闭其他任务。Linux/Docker 显式 true 启动虚拟桌面，可在浏览器 App 查看和接管。" },
      interactionMode: { type: "string", enum: ["humanized", "direct"], description: "省略时已有会话保留原模式，新会话沿用账号设置或默认 humanized。显式指定只作用于该逻辑会话；同名已运行会话不允许静默变更。与有头/无头模式相互独立。" },
      viewport: { ...viewportProperty, description: "进程的固定窗口尺寸。省略时复用同 Profile 已运行进程的尺寸，首次启动使用账号默认值；显式值与已运行尺寸冲突时返回差异，不调整其他任务的窗口。" },
      confirm: confirmProperty
    }, ["session", "confirm"])
  },
  {
    name: "browser_disposable_launch",
    description: "Launch an unregistered disposable browser identity for public diagnostics or low-risk logged-out tasks. Its viewport defaults to 1920x1080 and lasts only for this browser session. A non-empty domain allowlist is required, sensitive actions are blocked, and the temporary Profile is removed after normal stop or stale-runtime cleanup.",
    inputSchema: objectSchema({
      session: sessionProperty,
      mode: { type: "string", enum: ["chrome", "fingerprint"] },
      fingerprintSeed: { type: "integer", minimum: 0, maximum: 4294967295 },
      browserPath: { type: "string" },
      proxyServer: { type: "string", description: "Credential-free HTTP, HTTPS, SOCKS4, or SOCKS5 proxy URL." },
      proxyRef: { type: "string", description: "Uppercase environment variable containing an authenticated HTTP(S) proxy URL." },
      timezone: { type: "string" },
      locale: { type: "string" },
      gpuMode: { type: "string", enum: ["seed", "real"] },
      disableSpoofing: { type: "array", uniqueItems: true, items: { type: "string", enum: ["font", "audio", "canvas", "clientrects", "gpu"] }, description: "Omit for real Canvas. Explicit [] enables seed-based Canvas spoofing with a known crash risk in the pinned engine." },
      allowedDomains: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" }, description: "Required exact-host allowlist for this disposable session." },
      url: { type: "string" },
      headed: { type: "boolean", description: "是否使用有头模式；省略时 Windows 默认有头，Linux/Docker 按显示环境自动选择。Linux/Docker 显式设为 true 时启动会话独立的虚拟桌面，可通过右侧浏览器面板查看和接管。" },
      interactionMode: { type: "string", enum: ["humanized", "direct"], description: "可省略，默认 humanized；与有头/无头模式相互独立。" },
      viewport: viewportProperty,
      confirm: confirmProperty
    }, ["session", "mode", "allowedDomains", "confirm"])
  },
  {
    name: "browser_connect",
    description: "Attach to a running local CDP browser. Pass its HTTP discovery URL or the browser-level webSocketDebuggerUrl from /json/version.",
    inputSchema: objectSchema({ session: sessionProperty, cdpUrl: { type: "string" }, accountId: { type: "string" }, accountScope: accountScopeProperty, interactionMode: { type: "string", enum: ["humanized", "direct"], default: "humanized" }, confirm: confirmProperty }, ["session", "cdpUrl", "confirm"])
  },
  {
    name: "browser_stop",
    description: "Stop a managed browser session or detach from an attached session.",
    inputSchema: objectSchema({ session: sessionProperty, confirm: confirmProperty }, ["session", "confirm"])
  },
  {
    name: "browser_tabs",
    description: "List page tabs in a browser session.",
    inputSchema: objectSchema({ session: sessionProperty }, ["session"])
  },
  {
    name: "browser_switch_tab",
    description: "Switch the active CDP page target for a browser session.",
    inputSchema: objectSchema({ session: sessionProperty, targetId: { type: "string" } }, ["session", "targetId"])
  },
  {
    name: "browser_frames",
    description: "List same-process frames and cross-origin/out-of-process iframe targets for the active page. Frame URLs are sanitized before output.",
    inputSchema: objectSchema({ session: sessionProperty }, ["session"])
  },
  {
    name: "browser_switch_frame",
    description: "Select a same-process or attached cross-origin iframe as the interaction context, or omit targetId to return to the main document. The frame URL is checked against the account domain policy before selection.",
    inputSchema: objectSchema({ session: sessionProperty, targetId: { type: "string", description: "Iframe target ID from browser_frames. Omit to select the main document." } }, ["session"])
  },
  {
    name: "browser_open",
    description: "Open a URL in one call. Reuse this caller-owned session, or start it with confirm=true using the configured default account; no environment/account-list preflight. Explicit account/mode never silently switches an existing session. Omit accountScope for project-first lookup. Does not create accounts, install programs or retry failed navigation. Use direct URLs for initial entry or explicit targets; prefer visible in-page navigation within site workflows. Account domain allowlists and manual control remain enforced.",
    inputSchema: objectSchema({ session: sessionProperty, url: { type: "string" }, newTab: { type: "boolean", default: false },
      accountId: { type: "string", description: "Optional configured identity for a new session; existing sessions must match." },
      accountScope: accountScopeProperty, mode: { type: "string", enum: ["chrome", "fingerprint", "obscura"] },
      headed: { type: "boolean", description: "New session display policy. true enables the Linux/Docker virtual desktop. A running session keeps its current display policy." },
      confirm: confirmProperty }, ["session", "url"])
  },
  {
    name: "browser_state",
    description: "Return compact indexed interactive page state. Call this before click or type; refs expire after navigation.",
    inputSchema: objectSchema({ session: sessionProperty, maxElements: { type: "integer", minimum: 1, maximum: 300, default: 120 } }, ["session"])
  },
  {
    name: "browser_events",
    description: "Return the bounded session event buffer for dialogs and downloads. Events are drained by default.",
    inputSchema: objectSchema({ session: sessionProperty, drain: { type: "boolean", default: true } }, ["session"])
  },
  {
    name: "browser_dialog",
    description: "Inspect, accept, or dismiss a native JavaScript dialog. Handling a dialog requires explicit confirmation; prompt text may only come from an uppercase environment variable.",
    inputSchema: objectSchema({
      session: sessionProperty,
      action: { type: "string", enum: ["status", "accept", "dismiss"] },
      promptTextRef: { type: "string", description: "Uppercase environment variable containing prompt text." },
      recordAs: { type: "string", description: "Workflow parameter name used instead of recording prompt text." },
      confirm: confirmProperty
    }, ["session", "action"])
  },
  {
    name: "browser_upload",
    description: "Set one local file on an indexed file input through CDP. The absolute path must come from an uppercase environment variable and upload always requires explicit confirmation.",
    inputSchema: objectSchema({
      session: sessionProperty,
      ref: { type: "integer" },
      pathRef: { type: "string", description: "Uppercase environment variable containing the absolute local file path." },
      recordAs: { type: "string", description: "Workflow parameter name used instead of recording the local path." },
      confirm: confirmProperty
    }, ["session", "ref", "pathRef", "confirm"])
  },
  {
    name: "browser_click",
    description: "Humanized click on an indexed element from browser_state.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "ref"])
  },
  {
    name: "browser_hover",
    description: "Humanized pointer movement to an indexed element without clicking.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" } }, ["session", "ref"])
  },
  {
    name: "browser_double_click",
    description: "Humanized double click using native CDP click counts.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "ref"])
  },
  {
    name: "browser_right_click",
    description: "Humanized right click on an indexed element.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "ref"])
  },
  {
    name: "browser_press_key",
    description: "Press a bounded named key or modifier chord, optionally after focusing an indexed element.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, key: { type: "string" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "key"])
  },
  {
    name: "browser_select_option",
    description: "Select one native select option through focused keyboard interaction and verify the result.",
    inputSchema: objectSchema({
      session: sessionProperty,
      ref: { type: "integer" },
      value: { type: "string" },
      label: { type: "string" },
      index: { type: "integer", minimum: 0 },
      recordAs: { type: "string" },
      sensitive: { type: "boolean", default: false },
      confirm: confirmProperty
    }, ["session", "ref"])
  },
  {
    name: "browser_check",
    description: "Check a checkbox or radio only when its current state differs, then verify it.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "ref"])
  },
  {
    name: "browser_uncheck",
    description: "Uncheck a checkbox only when its current state differs, then verify it.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "ref"])
  },
  {
    name: "browser_drag_drop",
    description: "Humanized pointer drag from one indexed element to another with the left button held.",
    inputSchema: objectSchema({ session: sessionProperty, sourceRef: { type: "integer" }, targetRef: { type: "integer" }, sensitive: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "sourceRef", "targetRef"])
  },
  {
    name: "browser_scroll_into_view",
    description: "Bring an indexed element into view through bounded segmented wheel input.",
    inputSchema: objectSchema({ session: sessionProperty, ref: { type: "integer" } }, ["session", "ref"])
  },
  {
    name: "browser_download_wait",
    description: "Wait for a CDP download completion event and optional expected filename, then verify the managed download path.",
    inputSchema: objectSchema({ session: sessionProperty, guid: { type: "string" }, fileName: { type: "string" }, timeoutMs: { type: "integer", minimum: 100, maximum: 300000, default: 30000 } }, ["session"])
  },
  {
    name: "browser_popup_wait",
    description: "Wait for a non-active page target matching optional URL/title text and optionally switch to it.",
    inputSchema: objectSchema({ session: sessionProperty, urlContains: { type: "string" }, titleContains: { type: "string" }, timeoutMs: { type: "integer", minimum: 100, maximum: 120000, default: 10000 }, switchTo: { type: "boolean", default: true } }, ["session"])
  },
  {
    name: "browser_type",
    description: "Humanized per-key input into an indexed element. Sensitive values should use textRef or SecretRef; literal sensitive text requires explicit plaintext-risk acceptance and confirmation.",
    inputSchema: objectSchema({
      session: sessionProperty,
      ref: { type: "integer" },
      text: { type: "string", description: "Literal non-sensitive text." },
      textRef: { type: "string", description: "Uppercase environment variable containing sensitive text." },
      secretRef: secretRefProperty,
      field: { type: "string", enum: ["secret", "username"], description: "Field to resolve from SecretRef. Omit for secret." },
      allowPlaintext: { type: "boolean", default: false, description: "Explicitly accept that literal sensitive text enters the chat/MCP request path. SecretRef is strongly recommended." },
      clear: { type: "boolean", default: true },
      typingStyle: { type: "string", enum: ["natural", "precise"], default: "natural" },
      sensitive: { type: "boolean", default: false },
      confirm: confirmProperty,
      recordAs: { type: "string", description: "Workflow parameter name used instead of recording the value." }
    }, ["session", "ref"])
  },
  {
    name: "browser_scroll",
    description: "Humanized segmented page scrolling.",
    inputSchema: objectSchema({ session: sessionProperty, direction: { type: "string", enum: ["up", "down"] }, amount: { type: "integer", minimum: 50, maximum: 3000 } }, ["session"])
  },
  {
    name: "browser_wait",
    description: "Wait for a bounded duration and record the wait when workflow recording is active.",
    inputSchema: objectSchema({ session: sessionProperty, milliseconds: { type: "integer", minimum: 0, maximum: 30000 } }, ["session"])
  },
  {
    name: "browser_screenshot",
    description: "Save a PNG screenshot under the plugin artifact directory.",
    inputSchema: objectSchema({ session: sessionProperty, fileName: { type: "string" }, fullPage: { type: "boolean", default: false } }, ["session"])
  },
  {
    name: "workflow_record_start",
    description: "Start recording successful browser actions into a deterministic local workflow.",
    inputSchema: objectSchema({ session: sessionProperty, name: { type: "string" }, description: { type: "string" } }, ["session", "name"])
  },
  {
    name: "workflow_record_stop",
    description: "Stop recording and persist the workflow.",
    inputSchema: objectSchema({ session: sessionProperty, save: { type: "boolean", default: true } }, ["session"])
  },
  {
    name: "workflow_list",
    description: "List recorded deterministic browser workflows.",
    inputSchema: objectSchema({})
  },
  {
    name: "workflow_get",
    description: "Read and schema-check a local Unified Workflow.",
    inputSchema: objectSchema({ name: { type: "string" } }, ["name"])
  },
  {
    name: "workflow_validate",
    description: "Validate an inline workflow or a named local workflow without executing it.",
    inputSchema: objectSchema({ name: { type: "string" }, workflow: { type: "object", additionalProperties: true } })
  },
  {
    name: "workflow_save",
    description: "Validate and save an inline Unified Workflow. Sensitive parameters may not contain defaults or literals.",
    inputSchema: objectSchema({ workflow: { type: "object", additionalProperties: true }, overwrite: { type: "boolean", default: false }, confirm: confirmProperty }, ["workflow", "confirm"])
  },
  {
    name: "workflow_delete",
    description: "Delete a local Unified Workflow definition. Exported Skills are not deleted.",
    inputSchema: objectSchema({ name: { type: "string" }, confirm: confirmProperty }, ["name", "confirm"])
  },
  {
    name: "workflow_dry_run",
    description: "Validate a workflow and report required parameters, sensitive steps, side effects, outputs, and bounded step count without browser execution.",
    inputSchema: objectSchema({ name: { type: "string" }, workflow: { type: "object", additionalProperties: true } })
  },
  {
    name: "workflow_skill_inspect",
    description: `Read, parse, validate, and return the canonical ${WORKFLOW_HASH_ALGORITHM} hash for a Skill-bundled workflow. This is read-only and performs no browser action.`,
    inputSchema: objectSchema({
      skill: { type: "string", pattern: "^[a-z0-9][a-z0-9._-]{0,80}$", description: "Installed Skill name." },
      skillScope: { type: "string", enum: ["global", "project"], default: "global", description: "Scope of the Skill-bundled workflow." },
      workflowFile: { type: "string", pattern: "^references/[a-z0-9][a-z0-9._-]{0,80}\\.json$", default: "references/workflow.json", description: "Direct JSON file under the Skill references directory." }
    }, ["skill"])
  },
  {
    name: "workflow_locator_probe",
    description: "Read-only TargetPlan probe. Resolves a locator in the current browser session and reports main candidates, Anchor stages, visibility, uniqueness, and bounded element summaries. It never clicks, types, navigates, saves, records, or invokes business actions.",
    inputSchema: objectSchema({
      session: sessionProperty,
      locator: { oneOf: [{ type: "object", additionalProperties: true }, { type: "string" }], description: "Inline locator or TargetPlan. Use either locator or name plus targetRef." },
      name: { type: "string", description: "Named local workflow containing targetRef. Use either name plus targetRef or locator." },
      targetRef: { type: "string", description: "TargetPlan name inside the named local workflow." },
      parameters: { type: "object", additionalProperties: true, description: "Only non-sensitive declared workflow parameters used by the TargetPlan may be supplied." }
    }, ["session"])
  },
  {
    name: "workflow_trace",
    description: "Inspect the bounded privacy-aware successful-action trace for a browser session, or drain it after promotion.",
    inputSchema: objectSchema({ session: sessionProperty, clear: { type: "boolean", default: false } }, ["session"])
  },
  {
    name: "workflow_promote_trace",
    description: "Convert a successful natural-language browser session trace into a validated Unified Workflow draft with typed parameters.",
    inputSchema: objectSchema({ session: sessionProperty, name: { type: "string" }, description: { type: "string" }, overwrite: { type: "boolean", default: false }, confirm: confirmProperty }, ["session", "name", "confirm"])
  },
  {
    name: "workflow_replay",
    description: "Replay a local named workflow or a hash-pinned workflow bundled in an installed Skill, using inline parameters or a one-time parameter set.",
    inputSchema: objectSchema({
      session: sessionProperty,
      name: { type: "string", description: "Local workflow name. Use either name or skill." },
      skill: { type: "string", description: "Installed Skill name. Use either skill or name." },
      skillScope: { type: "string", enum: ["global", "project"], default: "global", description: "Scope of a Skill-bundled workflow. Project scope is resolved only under the current project's .pi/skills directory." },
      workflowFile: { type: "string", pattern: "^references/[a-z0-9][a-z0-9._-]{0,80}\\.json$", description: "Fixed workflow file under the Skill references directory. Defaults to references/workflow.json." },
      workflowHash: canonicalWorkflowHashProperty,
      parameters: { type: "object", additionalProperties: true, description: "Sensitive values should use {env: VARIABLE_NAME} or {secretRef: {...}}. Runtime literals require allowPlaintextSensitive=true." },
      parameterSetId: { type: "string", pattern: "^[a-f0-9]{32}$", description: "One-time parameter set from the shared workflow-input spool. Mutually exclusive with parameters." },
      allowPlaintextSensitive: { type: "boolean", default: false, description: "Explicitly accept plaintext sensitive runtime parameters entering the MCP request path. They are still excluded from workflow/run persistence." },
      totalTimeoutMs: { type: "integer", minimum: 1000, maximum: 3600000, default: 300000 },
      confirmSensitive: confirmProperty
    }, ["session"])
  },
  {
    name: "workflow_resume",
    description: "Resume a workflow waiting for manual challenge handling. Explicitly retry the waiting step or continue after the user completed it.",
    inputSchema: objectSchema({
      runId: { type: "string", pattern: "^[a-f0-9]{32}$" },
      session: sessionProperty,
      action: { type: "string", enum: ["retry", "continue"] },
      parameters: { type: "object", additionalProperties: true, description: "Parameters must be supplied again; sensitive runtime literals require allowPlaintextSensitive=true." },
      parameterSetId: { type: "string", pattern: "^[a-f0-9]{32}$", description: "One-time parameter set retained while the run waits for manual challenge handling." },
      allowPlaintextSensitive: { type: "boolean", default: false, description: "Explicitly accept plaintext sensitive runtime parameters entering the MCP request path." },
      totalTimeoutMs: { type: "integer", minimum: 1000, maximum: 3600000, default: 300000 },
      confirmSensitive: confirmProperty,
      confirm: confirmProperty
    }, ["runId", "action", "confirm"])
  },
  {
    name: "workflow_import",
    description: "Import a validated self-contained browser-workflow-* Skill into local workflow storage using its SHA-256. No arbitrary paths are accepted.",
    inputSchema: objectSchema({ skill: { type: "string" }, workflowHash: canonicalWorkflowHashProperty, overwrite: { type: "boolean", default: false }, confirm: confirmProperty }, ["skill", "workflowHash", "confirm"])
  },
  {
    name: "workflow_run_list",
    description: "List recent persisted workflow runs without exposing parameter values.",
    inputSchema: objectSchema({})
  },
  {
    name: "workflow_run_result",
    description: "Read a persisted workflow run, including step timing, attempts, status, errors, and redacted outputs.",
    inputSchema: objectSchema({ runId: { type: "string", pattern: "^[a-f0-9]{32}$" } }, ["runId"])
  },
  {
    name: "workflow_export_skill",
    description: "Export a self-contained workflow Skill with schema validation and a pinned SHA-256.",
    inputSchema: objectSchema({ name: { type: "string" }, overwrite: { type: "boolean", default: false }, confirm: confirmProperty }, ["name", "confirm"])
  }
];

export async function callTool(name, args = {}, context = {}) {
  if (process.env.PINORY_BROWSER_GLOBAL_ACCOUNTS === "0" && args.accountScope === "global") throw new Error("严格浏览器 Runner 未挂载全局 Profile，只能使用项目账号");
  try {
    return await manager.withActivity(() => callToolImpl(name, args, context), {
      session: args.session,
      touch: !["browser_environment", "browser_state", "browser_events", "browser_job_status", "browser_job_list", "workflow_run_list", "workflow_run_result"].includes(name)
    });
  } catch (error) {
    throw await enrichToolError(error, { tool: name, args, manager });
  }
}

async function callToolImpl(name, args = {}, context = {}) {
  switch (name) {
    case "browser_environment": return manager.environment(args.sessionOwner);
    case "browser_identity_probe": return await probeIdentity(manager, args.session);
    case "fingerprint_seed_search":
      requireConfirmation(args.confirm, "searching fingerprint seeds");
      return args.background === false
        ? await searchFingerprintSeeds(manager, args, context)
        : jobs.start("fingerprint-seed-search", args, (jobContext) => manager.withActivity(() => searchFingerprintSeeds(manager, args, jobContext)));
    case "canvas_consistency_probe":
      requireConfirmation(args.confirm, "probing Canvas consistency");
      return args.background === false
        ? await probeCanvasConsistency(manager, args, context)
        : jobs.start("canvas-consistency-probe", args, (jobContext) => manager.withActivity(() => probeCanvasConsistency(manager, args, jobContext)));
    case "browser_job_status": return jobs.status(args.jobId, Boolean(args.includeResult));
    case "browser_job_list": return jobs.list();
    case "browser_job_cancel":
      requireConfirmation(args.confirm, "cancelling a browser job");
      return jobs.cancel(args.jobId);
    case "account_list": return listAccounts(args.accountScope, args.includeShadowed === true).map(withIdentityWarnings);
    case "account_save":
      requireConfirmation(args.confirm, "saving a browser identity");
      return withIdentityWarnings(saveAccount(args, args.accountScope));
    case "account_delete":
      requireConfirmation(args.confirm, "deleting a browser identity");
      return { deleted: deleteAccount(args.accountId, args.accountScope), accountId: args.accountId, accountScope: args.accountScope ?? "project" };
    case "fingerprint_install": return await installFingerprintChromium(args);
    case "browser_install":
      requireConfirmation(args.confirm, "installing managed Chromium");
      return await installManagedChromium(args);
    case "browser_launch": {
      requireConfirmation(args.confirm, "launching a browser identity");
      const launchArgs = resolveLaunchArguments(args);
      const result = await manager.launch({ ...launchArgs, signal: context.signal });
      return withIdentityWarnings(result, launchArgs.resolvedAccount);
    }
    case "browser_disposable_launch": {
      requireConfirmation(args.confirm, "launching a disposable browser");
      if (!Array.isArray(args.allowedDomains) || args.allowedDomains.length === 0) throw new Error("disposable sessions require a non-empty allowedDomains list");
      const suffix = randomUUID().replaceAll("-", "").slice(0, 12);
      const profileName = `disposable-${String(args.session).slice(0, 36)}-${suffix}`;
      const transientAccount = normalizeAccount({ ...args, accountId: `disposable-${suffix}`, profileName });
      const result = await manager.launch({ ...args, accountId: undefined, transientAccount, disposable: true, signal: context.signal });
      return withIdentityWarnings(result, transientAccount);
    }
    case "browser_connect":
      requireConfirmation(args.confirm, "attaching to a live browser");
      return await manager.connect(args);
    case "browser_stop":
      requireConfirmation(args.confirm, "stopping a browser session");
      return await manager.stop(args.session);
    case "browser_tabs": return await manager.tabs(args.session);
    case "browser_switch_tab": return await manager.switchTab(args.session, args.targetId);
    case "browser_frames": return await manager.frames(args.session);
    case "browser_switch_frame": return await manager.switchFrame(args.session, args.targetId);
    case "browser_open": return await openBrowser(args, context);
    case "browser_state": return await state(manager, args.session, args.maxElements);
    case "browser_events": return manager.events(args.session, args.drain !== false);
    case "browser_dialog": {
      if (args.action === "status") return manager.dialogState(args.session);
      requireConfirmation(args.confirm, `${args.action}ing a browser dialog`);
      let promptText;
      if (args.promptTextRef !== undefined) {
        if (manager.get(args.session).recording && !args.recordAs) throw new Error("recordAs is required when recording dialog prompt text");
        promptText = resolveEnvironmentReference(args.promptTextRef, "promptTextRef");
      }
      const result = await manager.handleDialog(args.session, { accept: args.action === "accept", promptText });
      manager.record(args.session, {
        type: "dialog",
        action: args.action,
        prompt: args.promptTextRef !== undefined ? { parameter: args.recordAs ?? "dialog_prompt" } : undefined,
        sensitive: args.promptTextRef !== undefined
      });
      return result;
    }
    case "browser_upload": {
      requireConfirmation(args.confirm, "uploading a local file");
      if (manager.get(args.session).disposable) throw new Error("uploads are not allowed in disposable sessions");
      const filePath = resolveEnvironmentReference(args.pathRef, "pathRef");
      return await uploadFile(manager, { session: args.session, ref: args.ref, filePath, recordAs: args.recordAs });
    }
    case "browser_click":
      rejectDisposableSensitiveAction(args);
      return await click(manager, args);
    case "browser_hover": return await hover(manager, args);
    case "browser_double_click":
      rejectDisposableSensitiveAction(args);
      return await doubleClick(manager, args);
    case "browser_right_click":
      rejectDisposableSensitiveAction(args);
      return await rightClick(manager, args);
    case "browser_press_key":
      rejectDisposableSensitiveAction(args);
      return await pressKey(manager, args);
    case "browser_select_option":
      rejectDisposableSensitiveAction(args);
      return await selectOption(manager, args);
    case "browser_check":
      rejectDisposableSensitiveAction(args);
      return await setChecked(manager, { ...args, checked: true });
    case "browser_uncheck":
      rejectDisposableSensitiveAction(args);
      return await setChecked(manager, { ...args, checked: false });
    case "browser_drag_drop":
      rejectDisposableSensitiveAction(args);
      return await dragDrop(manager, args);
    case "browser_scroll_into_view": return await scrollIntoView(manager, args);
    case "browser_download_wait": {
      const result = await manager.waitForDownload(args.session, args);
      manager.record(args.session, { type: "downloadWait", guid: args.guid, fileName: args.fileName, timeoutMs: args.timeoutMs });
      return result;
    }
    case "browser_popup_wait": {
      const result = await manager.waitForPopup(args.session, args);
      manager.record(args.session, { type: "popupWait", urlContains: args.urlContains, titleContains: args.titleContains, timeoutMs: args.timeoutMs, switchTo: args.switchTo !== false });
      return result;
    }
    case "browser_type": {
      rejectSensitiveLiteral(args);
      rejectDisposableSensitiveAction(args);
      const resolved = await resolveTypeArguments(args, context);
      try {
        return await typeText(manager, { ...resolved.args, signal: context.signal });
      } catch (error) {
        throw resolved.redactError?.(error) ?? error;
      } finally {
        resolved.args.text = "";
        await resolved.release?.();
      }
    }
    case "browser_scroll": return await scroll(manager, args);
    case "browser_wait": return await waitFor(manager, args);
    case "browser_screenshot": return await screenshot(manager, args);
    case "workflow_record_start": return startRecording(manager, args);
    case "workflow_record_stop": return stopRecording(manager, args);
    case "workflow_list": return workflowList();
    case "workflow_get": return workflowGet(args);
    case "workflow_validate": return workflowValidate(args);
    case "workflow_save":
      requireConfirmation(args.confirm, "saving an inline workflow");
      return workflowSave(args);
    case "workflow_delete":
      requireConfirmation(args.confirm, "deleting a workflow");
      return workflowDelete(args);
    case "workflow_dry_run": return workflowDryRun(args);
    case "workflow_skill_inspect": return inspectWorkflowSkill(args, context.authorizedWorkflowSource);
    case "workflow_locator_probe": return await probeWorkflowLocator(manager, { session: args.session, locator: resolveProbeLocator(args) });
    case "workflow_trace": return workflowTrace(manager, args);
    case "workflow_promote_trace":
      requireConfirmation(args.confirm, "promoting a browser trace into a workflow");
      return promoteTrace(manager, args);
    case "workflow_replay": {
      const resolveSecret = createTaskSecretResolver(context);
      try {
        const run = await replayWorkflow(manager, { ...args, signal: context.signal, resolveSecret }, context.authorizedWorkflowSource);
        return workflowReplaySummary(run);
      } finally { await resolveSecret.endTask(); }
    }
    case "workflow_resume": {
      requireConfirmation(args.confirm, "resuming a paused workflow");
      const resolveSecret = createTaskSecretResolver(context);
      try {
        const run = await resumeWorkflow(manager, { ...args, signal: context.signal, resolveSecret }, context.authorizedWorkflowSource);
        return workflowReplaySummary(run);
      } finally { await resolveSecret.endTask(); }
    }
    case "workflow_import":
      requireConfirmation(args.confirm, "importing a self-contained workflow Skill");
      return importWorkflowSkill(args);
    case "workflow_run_list": return workflowRuns();
    case "workflow_run_result": return workflowRun(args.runId);
    case "workflow_export_skill":
      requireConfirmation(args.confirm, "writing a global Skill");
      return exportWorkflowSkill(args);
    default: throw new Error(`unknown tool: ${name}`);
  }
}

export function resolveProbeLocator(args) {
  const hasInline = args.locator !== undefined && args.locator !== null;
  const hasNamed = args.name !== undefined || args.targetRef !== undefined;
  if (hasInline && hasNamed) throw new Error("workflow_locator_probe must use either locator or name plus targetRef");
  if (hasInline) return args.locator;
  if (!args.name || !args.targetRef) throw new Error("workflow_locator_probe requires locator or name plus targetRef");
  const workflow = workflowGet({ name: args.name });
  const target = workflow.targets?.[args.targetRef];
  if (!target) throw new Error(`unknown workflow targetRef: ${args.targetRef}`);
  const definitions = workflow.parameters ?? {};
  const supplied = args.parameters ?? {};
  for (const name of Object.keys(supplied)) {
    if (!definitions[name]) throw new Error(`workflow locator parameter is not declared: ${name}`);
    if (definitions[name].sensitive) throw new Error(`workflow_locator_probe cannot accept sensitive parameter: ${name}`);
  }
  return resolveProbeStructure(target, definitions, supplied);
}

function resolveProbeStructure(value, definitions, supplied) {
  if (Array.isArray(value)) return value.map((item) => resolveProbeStructure(item, definitions, supplied));
  if (!value || typeof value !== "object") return value;
  if (Object.hasOwn(value, "$param")) {
    if (Object.keys(value).length !== 1) throw new Error("workflow locator parameter references must contain only $param");
    const name = String(value.$param ?? "");
    const definition = definitions[name];
    if (!definition) throw new Error(`workflow locator parameter is not declared: ${name}`);
    if (definition.sensitive) throw new Error(`workflow_locator_probe cannot resolve sensitive parameter: ${name}`);
    const resolved = Object.hasOwn(supplied, name) ? supplied[name] : definition.default;
    if (resolved === undefined) throw new Error(`workflow locator parameter is missing: ${name}`);
    if (resolved && typeof resolved === "object") throw new Error(`workflow locator parameter must be a scalar: ${name}`);
    return resolved;
  }
  if (Object.hasOwn(value, "$var") || Object.hasOwn(value, "$item")) throw new Error("workflow_locator_probe cannot resolve $var or $item without a running workflow");
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, resolveProbeStructure(item, definitions, supplied)]));
}

function resolveLaunchArguments(args) {
  const { session, sessionName, sessionOwner, accountId: requestedAccount, accountScope, mode, url, headed, interactionMode, viewport } = args;
  const launch = { session, sessionName, sessionOwner, accountId: requestedAccount, accountScope, mode, url, headed, interactionMode, viewport };
  if (mode === "chrome" && !requestedAccount && !accountScope) return launch;
  const accountId = args.accountId ?? "default";
  const account = requireAccount(accountId, args.accountScope);
  return {
    ...launch,
    accountId,
    accountScope: account.accountScope,
    resolvedAccount: account,
    mode: args.mode ?? account.mode
  };
}

async function openBrowser(args, context) {
  // Navigation is an action, not an idempotent readiness check. Concurrent
  // requests must not launch twice or unexpectedly navigate the same page.
  if (openingSessions.has(args.session)) throw Object.assign(new Error("This browser session is already opening a URL; wait for its result before another navigation."), { code: "BROWSER_SESSION_BUSY" });
  openingSessions.add(args.session);
  try {
    context.signal?.throwIfAborted();
    const runtime = manager.sessions.get(args.session);
    if (runtime?.starting || runtime?.stopping || manager.launchingSessions.has(args.session)) {
      throw Object.assign(new Error("This browser session is starting or closing; wait for its lifecycle operation before navigation."), { code: "BROWSER_SESSION_BUSY" });
    }
    if (runtime) {
      if (args.accountId !== undefined && args.accountId !== runtime.accountId
        || args.accountScope !== undefined && args.accountScope !== runtime.accountScope
        || args.mode !== undefined && args.mode !== runtime.mode) {
        throw Object.assign(new Error("The existing browser session uses a different identity or mode; choose a separate session explicitly."), { code: "BROWSER_SESSION_CONFIGURATION_MISMATCH" });
      }
      return await manager.open(args.session, args.url, Boolean(args.newTab));
    }
    requireConfirmation(args.confirm, "starting a browser to open a URL");
    const launchArgs = resolveLaunchArguments(args);
    const result = await manager.launch({ ...launchArgs, signal: context.signal });
    // A simultaneous explicit browser_launch may have created this session.
    // Launch reuse deliberately does not navigate, so finish the open here.
    if (result.reused) return await manager.open(args.session, args.url, Boolean(args.newTab));
    return withIdentityWarnings({ ...result, started: true }, launchArgs.resolvedAccount);
  } finally { openingSessions.delete(args.session); }
}

function withIdentityWarnings(result, account = result) {
  if ((account?.mode ?? result?.mode) !== "fingerprint") return result;
  const canvasDisabled = account?.disableSpoofing?.includes("canvas") ?? true;
  const warning = canvasDisabled
    ? "Canvas policy: real execution-machine rendering. It may link accounts on the same machine; acceptance depends on the website. Keep or change this user-selected policy explicitly."
    : "Canvas policy: seed-based spoofing. Some websites detect modified rendering; acceptance depends on the website. Keep or change this user-selected policy explicitly.";
  const issue = fingerprintCanvasIssue({ mode: "fingerprint", version: result?.browserVersion ?? (account?.browserPath ? undefined : fingerprintVersion), disableSpoofing: account?.disableSpoofing });
  return { ...result, warnings: [issue ? `${warning} ${issue.message} ${issue.url}` : warning] };
}

function requireConfirmation(value, action) {
  if (value !== true) throw new Error(`${action} requires confirm=true`);
}

function resolveEnvironmentReference(value, label) {
  const ref = String(value ?? "");
  if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(ref)) throw new Error(`${label} must be an uppercase environment variable name`);
  if (process.env[ref] === undefined) throw new Error(`environment variable is not set: ${ref}`);
  return process.env[ref];
}

function rejectSensitiveLiteral(args) {
  if (args.sensitive && args.text !== undefined && args.allowPlaintext !== true) {
    throw new Error("sensitive literal text requires allowPlaintext=true; textRef or secretRef is strongly recommended");
  }
  if (!args.sensitive && args.secretRef !== undefined) throw new Error("secretRef requires sensitive=true");
  if (!args.sensitive && args.allowPlaintext === true) throw new Error("allowPlaintext is only valid with sensitive=true");
}

function rejectDisposableSensitiveAction(args) {
  if (args.sensitive && manager.get(args.session).disposable) {
    throw new Error("sensitive actions are not allowed in disposable sessions");
  }
}

async function resolveTypeArguments(args, context) {
  if (args.sensitive) {
    if (args.confirm !== true) throw new Error("sensitive input requires confirm=true");
    if (args.text !== undefined && args.allowPlaintext !== true) throw new Error("sensitive literal text requires allowPlaintext=true");
    const sources = [args.text !== undefined, args.textRef !== undefined, args.secretRef !== undefined].filter(Boolean).length;
    if (sources !== 1) throw new Error("sensitive input requires exactly one of text, textRef, or secretRef");
    if (args.secretRef !== undefined) {
      const secretRef = normalizeSecretRef(args.secretRef);
      if (!secretRef) throw new Error("secretRef is invalid");
      const field = normalizeSecretField(args.field);
      if (!field) throw new Error("secret field must be secret or username");
      assertSecretBrokerAvailable(context);
      const origin = await readSecretOrigin(manager, args.session);
      const lease = await acquireSecretLease(secretRef, "browser_type", { ...context, field, origin });
      return {
        args: { ...args, secretRef, text: lease.value, expectedSecretOrigin: origin },
        redactError: (error) => redactSensitiveError(error, lease.value),
        release: () => lease.release()
      };
    }
    if (args.text !== undefined) return { args };
    const ref = String(args.textRef ?? "");
    if (!/^[A-Z][A-Z0-9_]{0,127}$/.test(ref)) throw new Error("sensitive textRef must be an uppercase environment variable name");
    if (process.env[ref] === undefined) throw new Error(`environment variable is not set: ${ref}`);
    return { args: { ...args, text: process.env[ref] } };
  }
  if (args.secretRef !== undefined) throw new Error("secretRef requires sensitive=true");
  if (args.field !== undefined) throw new Error("field requires secretRef with sensitive=true");
  if (args.textRef !== undefined) throw new Error("textRef requires sensitive=true");
  if (args.text === undefined) throw new Error("text is required for non-sensitive input");
  return { args };
}
