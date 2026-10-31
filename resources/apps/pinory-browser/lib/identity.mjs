import { createServer } from "node:http";
import { availableParallelism, totalmem } from "node:os";
import { evaluate } from "./cdp.mjs";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { paths } from "./paths.mjs";
import { accountProfileDir, deleteAccount, getAccount, removePath, saveAccount } from "./storage.mjs";
import { sleep } from "./timing.mjs";

const identityExpression = String.raw`(async () => {
  const fnv1a = (value) => {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index += 1) hash = Math.imul(hash ^ value.charCodeAt(index), 16777619);
    return (hash >>> 0).toString(16).padStart(8, '0');
  };
  const canvas = document.createElement('canvas');
  canvas.width = 320;
  canvas.height = 80;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'top';
  ctx.font = '18px Arial';
  ctx.fillStyle = '#f60';
  ctx.fillRect(12, 8, 180, 42);
  ctx.fillStyle = '#069';
  ctx.fillText('Pi identity baseline 012345', 16, 14);
  ctx.strokeStyle = 'rgba(30, 80, 170, .7)';
  ctx.arc(245, 38, 24, 0, Math.PI * 2);
  ctx.stroke();
  const canvasData = canvas.toDataURL();

  const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const uaData = navigator.userAgentData?.getHighEntropyValues
    ? await navigator.userAgentData.getHighEntropyValues(['architecture', 'bitness', 'model', 'platformVersion', 'fullVersionList']).catch(() => null)
    : null;
  let audio = null;
  try {
    const audioContext = new (window.AudioContext || window.webkitAudioContext)();
    audio = { sampleRate: audioContext.sampleRate, state: audioContext.state };
    await audioContext.close();
  } catch {}

  return {
    url: location.href,
    userAgent: navigator.userAgent,
    uaData,
    webdriver: navigator.webdriver,
    platform: navigator.platform,
    vendor: navigator.vendor,
    language: navigator.language,
    languages: [...navigator.languages],
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    hardwareConcurrency: navigator.hardwareConcurrency,
    deviceMemory: navigator.deviceMemory,
    maxTouchPoints: navigator.maxTouchPoints,
    plugins: [...navigator.plugins].map((plugin) => plugin.name),
    screen: {
      width: screen.width,
      height: screen.height,
      availWidth: screen.availWidth,
      availHeight: screen.availHeight,
      colorDepth: screen.colorDepth,
      pixelDepth: screen.pixelDepth,
      devicePixelRatio
    },
    canvas: { hash: fnv1a(canvasData), length: canvasData.length },
    webgl: gl ? {
      version: gl.getParameter(gl.VERSION),
      vendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      extensionCount: gl.getSupportedExtensions()?.length || 0,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE)
    } : null,
    audio
  };
})()`;

export function hostIdentity() {
  const memoryGiB = totalmem() / 1024 ** 3;
  return {
    logicalProcessors: availableParallelism(),
    memoryGiB: Math.round(memoryGiB * 10) / 10,
    memoryBucketGiB: memoryGiB >= 32 ? 32 : memoryGiB >= 16 ? 16 : memoryGiB >= 8 ? 8 : 4
  };
}

export async function probeIdentity(manager, session) {
  const runtime = await manager.ensurePage(session);
  const browser = await evaluate(runtime.connection, identityExpression);
  const account = runtime.accountId ? getAccount(runtime.accountId, runtime.accountScope) : null;
  const host = hostIdentity();
  const warnings = [];

  if (browser.webdriver) warnings.push("navigator.webdriver is true");
  if (Number.isFinite(browser.hardwareConcurrency) && Math.abs(browser.hardwareConcurrency - host.logicalProcessors) > 2) {
    warnings.push(`hardwareConcurrency ${browser.hardwareConcurrency} differs materially from host ${host.logicalProcessors}`);
  }
  if (Number.isFinite(browser.deviceMemory) && browser.deviceMemory > host.memoryBucketGiB) {
    warnings.push(`deviceMemory ${browser.deviceMemory} GB exceeds host bucket ${host.memoryBucketGiB} GB`);
  }
  if (account?.timezone && browser.timezone !== account.timezone) warnings.push(`timezone ${browser.timezone} does not match account ${account.timezone}`);
  if (account?.locale && !String(browser.language).toLowerCase().startsWith(account.locale.toLowerCase())) {
    warnings.push(`language ${browser.language} does not match account ${account.locale}`);
  }
  if (runtime.mode === "fingerprint" && !account?.disableSpoofing?.includes("canvas")) {
    warnings.push("Canvas spoofing is enabled; controlled Pixelscan testing detected masking on this configuration");
  }
  if (!browser.webgl) warnings.push("WebGL is unavailable");

  const score = Math.max(0, 100 - warnings.length * 20 - coreDistancePenalty(browser.hardwareConcurrency, host.logicalProcessors));
  return {
    session,
    accountId: runtime.accountId,
    mode: runtime.mode,
    interactionMode: runtime.interactionMode ?? "humanized",
    host,
    browser,
    consistency: { score, warnings }
  };
}

export async function searchFingerprintSeeds(manager, {
  count = 5,
  startSeed = Date.now() >>> 0,
  timezone = "Asia/Shanghai",
  locale = "zh-CN",
  gpuMode = "real"
} = {}, context = {}) {
  const total = Math.max(1, Math.min(8, Number(count) || 5));
  const initial = Number(startSeed) >>> 0;
  const candidates = [];
  const operationLock = acquireDirectoryLock(paths.diagnosticsLockDir, {
    label: "browser identity diagnostics",
    timeoutMs: 500,
    metadata: { operation: "fingerprint_seed_search" }
  });
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end("<!doctype html><title>Local Browser Identity Calibration</title>");
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    operationLock.release();
    throw error;
  }
  const address = server.address();
  const calibrationUrl = `http://127.0.0.1:${address.port}`;

  try {
    for (let index = 0; index < total; index += 1) {
      throwIfAborted(context.signal);
      reportProgress(context, index, total, `Testing fingerprint seed ${index + 1} of ${total}`);
      const seed = (initial + Math.imul(index, 2654435761)) >>> 0;
      const suffix = `${process.pid}-${index}-${seed.toString(16)}`.slice(0, 42);
      const accountId = `seed-probe-${suffix}`;
      const session = `seed-probe-${suffix}`;
      const account = saveAccount({
        accountId,
        mode: "fingerprint",
        profileName: accountId,
        fingerprintSeed: seed,
        timezone,
        locale,
        gpuMode,
        disableSpoofing: ["canvas", "gpu"],
        interactionMode: "direct",
        allowedDomains: ["127.0.0.1"]
      });
      try {
        await manager.launch({ session, accountId, mode: "fingerprint", url: calibrationUrl, headed: false, interactionMode: "direct", signal: context.signal });
        throwIfAborted(context.signal);
        const probe = await probeIdentity(manager, session);
        candidates.push({
          seed,
          score: probe.consistency.score,
          warnings: probe.consistency.warnings,
          hardwareConcurrency: probe.browser.hardwareConcurrency,
          deviceMemory: probe.browser.deviceMemory,
          screen: probe.browser.screen,
          webgl: probe.browser.webgl,
          canvas: probe.browser.canvas,
          userAgent: probe.browser.userAgent,
          timezone: probe.browser.timezone,
          language: probe.browser.language
        });
        reportProgress(context, index + 1, total, `Completed fingerprint seed ${index + 1} of ${total}`);
      } finally {
        try { await manager.stop(session); } catch {}
        await retryCleanup(() => deleteAccount(accountId), () => getAccount(accountId) === null, `temporary account ${accountId}`);
        await retryCleanup(() => removePath(accountProfileDir(account)), () => true, `temporary profile ${accountId}`);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    operationLock.release();
  }

  const host = hostIdentity();
  candidates.sort((left, right) => right.score - left.score || Math.abs((left.hardwareConcurrency ?? 0) - host.logicalProcessors) - Math.abs((right.hardwareConcurrency ?? 0) - host.logicalProcessors));
  return { localOnly: true, calibrationOrigin: "127.0.0.1", host, tested: total, recommended: candidates[0] ?? null, candidates };
}

async function retryCleanup(action, isComplete, label) {
  let lastError;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      action();
      if (isComplete()) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(100 + attempt * 100);
  }
  throw new Error(`failed to clean ${label}${lastError ? `: ${lastError.message}` : ""}`);
}

function reportProgress(context, progress, total, message) {
  context.reportProgress?.({ progress, total, message });
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error(signal.reason instanceof Error ? signal.reason.message : "operation cancelled");
  error.name = "AbortError";
  throw error;
}

function coreDistancePenalty(browserCores, hostCores) {
  if (!Number.isFinite(browserCores)) return 10;
  return Math.min(20, Math.abs(browserCores - hostCores) * 2);
}
