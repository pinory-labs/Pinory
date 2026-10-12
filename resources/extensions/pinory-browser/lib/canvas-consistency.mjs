import { createServer } from "node:http";
import { evaluate } from "./cdp.mjs";
import { acquireDirectoryLock } from "./file-lock.mjs";
import { paths } from "./paths.mjs";
import { accountProfileDir, deleteAccount, getAccount, removePath, saveAccount } from "./storage.mjs";
import { sleep } from "./timing.mjs";

const canvasAuditExpression = String.raw`(async () => {
  async function sampleCanvas(kind) {
    const fnvBytes = (bytes) => {
      let hash = 2166136261;
      for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
      return (hash >>> 0).toString(16).padStart(8, '0');
    };
    const pngBytes = (dataUrl) => {
      const binary = atob(dataUrl.split(',')[1] || '');
      return Uint8Array.from(binary, (character) => character.charCodeAt(0));
    };
    const round = (value) => Math.round(Number(value) * 1e6) / 1e6;
    const offscreen = kind === 'offscreen';
    const canvas = offscreen ? new OffscreenCanvas(320, 90) : document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 90;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.textBaseline = 'alphabetic';
    context.font = '18px Arial';
    context.fillStyle = '#f60';
    context.fillRect(11, 7, 181, 43);
    context.fillStyle = '#069';
    context.fillText('Pi Canvas audit 012345', 15, 35);
    context.strokeStyle = 'rgba(30, 80, 170, 0.7)';
    context.beginPath();
    context.arc(247, 42, 24, 0, Math.PI * 2);
    context.stroke();
    context.globalCompositeOperation = 'multiply';
    context.fillStyle = 'rgba(40, 190, 90, 0.45)';
    context.fillRect(138, 28, 94, 37);
    context.globalCompositeOperation = 'source-over';

    const metrics = context.measureText('Pi Canvas audit 012345');
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const imageDataHash = fnvBytes(imageData.data);
    const copy = offscreen ? new OffscreenCanvas(320, 90) : document.createElement('canvas');
    copy.width = 320;
    copy.height = 90;
    const copyContext = copy.getContext('2d', { willReadFrequently: true });
    copyContext.putImageData(imageData, 0, 0);
    const reconstructedImageDataHash = fnvBytes(copyContext.getImageData(0, 0, copy.width, copy.height).data);

    let dataUrlBytesHash = null;
    let blobBytesHash = null;
    let reconstructedPngHash = null;
    if (offscreen) {
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      const reconstructedBlob = await copy.convertToBlob({ type: 'image/png' });
      blobBytesHash = fnvBytes(new Uint8Array(await blob.arrayBuffer()));
      reconstructedPngHash = fnvBytes(new Uint8Array(await reconstructedBlob.arrayBuffer()));
    } else {
      const dataUrl = canvas.toDataURL('image/png');
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const reconstructed = copy.toDataURL('image/png');
      dataUrlBytesHash = fnvBytes(pngBytes(dataUrl));
      blobBytesHash = fnvBytes(new Uint8Array(await blob.arrayBuffer()));
      reconstructedPngHash = fnvBytes(pngBytes(reconstructed));
    }

    return {
      imageDataHash,
      dataUrlBytesHash,
      blobBytesHash,
      reconstructedPngHash,
      reconstructedImageDataHash,
      pngApisAgree: dataUrlBytesHash === null || dataUrlBytesHash === blobBytesHash,
      reconstructionAgrees: imageDataHash === reconstructedImageDataHash,
      metrics: {
        width: round(metrics.width),
        actualBoundingBoxLeft: round(metrics.actualBoundingBoxLeft),
        actualBoundingBoxRight: round(metrics.actualBoundingBoxRight),
        actualBoundingBoxAscent: round(metrics.actualBoundingBoxAscent),
        actualBoundingBoxDescent: round(metrics.actualBoundingBoxDescent)
      }
    };
  }

  const main = [];
  for (let index = 0; index < 3; index += 1) main.push(await sampleCanvas('dom'));

  let iframe = null;
  try {
    const frame = document.createElement('iframe');
    frame.src = 'about:blank';
    await new Promise((resolve) => {
      frame.onload = resolve;
      document.body.appendChild(frame);
      setTimeout(resolve, 1000);
    });
    iframe = await frame.contentWindow.eval('(' + sampleCanvas.toString() + ')(' + JSON.stringify('dom') + ')');
    frame.remove();
  } catch (error) {
    iframe = { error: String(error && error.message || error) };
  }

  let offscreen = null;
  try {
    offscreen = typeof OffscreenCanvas === 'function' ? await sampleCanvas('offscreen') : { unsupported: true };
  } catch (error) {
    offscreen = { error: String(error && error.message || error) };
  }

  let worker = null;
  try {
    if (typeof Worker !== 'function' || typeof OffscreenCanvas !== 'function') {
      worker = { unsupported: true };
    } else {
      const source = 'self.onmessage=async()=>{try{self.postMessage({ok:true,value:await (' + sampleCanvas.toString() + ')(' + JSON.stringify('offscreen') + ')})}catch(error){self.postMessage({ok:false,error:String(error&&error.message||error)})}}';
      const objectUrl = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
      const instance = new Worker(objectUrl);
      worker = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ error: 'worker timeout' }), 5000);
        instance.onmessage = (event) => {
          clearTimeout(timer);
          resolve(event.data.ok ? event.data.value : { error: event.data.error });
        };
        instance.onerror = (event) => {
          clearTimeout(timer);
          resolve({ error: event.message || 'worker error' });
        };
        instance.postMessage(null);
      });
      instance.terminate();
      URL.revokeObjectURL(objectUrl);
    }
  } catch (error) {
    worker = { error: String(error && error.message || error) };
  }

  return { main, iframe, offscreen, worker };
})()`;

export async function probeCanvasConsistency(manager, {
  fingerprintSeed,
  restarts = 2,
  timezone = "Asia/Shanghai",
  locale = "zh-CN",
  gpuMode = "real"
} = {}, context = {}) {
  const defaultAccount = getAccount("default");
  const seed = fingerprintSeed ?? defaultAccount?.fingerprintSeed;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) {
    throw new Error("canvas consistency probe requires fingerprintSeed or a configured default fingerprint account");
  }
  const restartCount = Math.max(1, Math.min(3, Number(restarts) || 2));
  const totalSteps = restartCount * 2 * 2;
  let completedSteps = 0;
  const operationLock = acquireDirectoryLock(paths.diagnosticsLockDir, {
    label: "browser identity diagnostics",
    timeoutMs: 500,
    metadata: { operation: "canvas_consistency_probe" }
  });
  const server = createServer((request, response) => {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    response.end("<!doctype html><title>Local Canvas Consistency Probe</title><body></body>");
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
  const url = `http://127.0.0.1:${address.port}/canvas-probe`;
  const variants = {};

  try {
    for (const variant of [
      { name: "realCanvas", disableSpoofing: ["canvas"] },
      { name: "spoofedCanvas", disableSpoofing: [] }
    ]) {
      const suffix = `${process.pid}-${seed.toString(16)}-${variant.name.toLowerCase()}`;
      const accountId = `canvas-probe-${suffix}`.slice(0, 64);
      const account = saveAccount({
        accountId,
        mode: "fingerprint",
        profileName: accountId,
        fingerprintSeed: seed,
        timezone,
        locale,
        gpuMode,
        disableSpoofing: variant.disableSpoofing,
        interactionMode: "direct",
        allowedDomains: ["127.0.0.1"]
      });
      const runs = [];
      try {
        for (let restart = 0; restart < restartCount; restart += 1) {
          throwIfAborted(context.signal);
          const session = `${accountId}-${restart}`.slice(0, 64);
          try {
            await manager.launch({ session, accountId, mode: "fingerprint", url, headed: false, interactionMode: "direct", signal: context.signal });
            const loads = [];
            for (let load = 0; load < 2; load += 1) {
              throwIfAborted(context.signal);
              context.reportProgress?.({ progress: completedSteps, total: totalSteps, message: `${variant.name}: restart ${restart + 1}/${restartCount}, load ${load + 1}/2` });
              if (load > 0) await manager.open(session, `${url}?load=${load}`);
              const runtime = await manager.ensurePage(session);
              loads.push(await evaluate(runtime.connection, canvasAuditExpression));
              completedSteps += 1;
              context.reportProgress?.({ progress: completedSteps, total: totalSteps, message: `${variant.name}: completed ${completedSteps}/${totalSteps}` });
            }
            runs.push({ restart, loads });
          } finally {
            try { await manager.stop(session); } catch {}
          }
        }
        variants[variant.name] = {
          disableSpoofing: variant.disableSpoofing,
          runs,
          consistency: summarizeCanvasRuns(runs)
        };
      } finally {
        await retryCleanup(() => deleteAccount(accountId), () => getAccount(accountId) === null, `temporary account ${accountId}`);
        await retryCleanup(() => removePath(accountProfileDir(account)), () => true, `temporary profile ${accountId}`);
      }
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
    operationLock.release();
  }

  return {
    localOnly: true,
    calibrationOrigin: "127.0.0.1",
    fingerprintSeed: seed,
    restarts: restartCount,
    loadsPerRestart: 2,
    variants,
    comparison: compareVariants(variants.realCanvas, variants.spoofedCanvas)
  };
}

export function summarizeCanvasRuns(runs) {
  const loads = runs.flatMap((run) => run.loads);
  const mainSamples = loads.flatMap((load) => load.main ?? []);
  const firstMainByLoad = loads.map((load) => load.main?.[0]).filter(Boolean);
  const firstMainByRestart = runs.map((run) => run.loads?.[0]?.main?.[0]).filter(Boolean);
  return {
    withinDocumentStable: loads.every((load) => unique((load.main ?? []).map(domSignature)).length <= 1),
    reloadStable: unique(firstMainByLoad.map(domSignature)).length <= 1,
    restartStable: unique(firstMainByRestart.map(domSignature)).length <= 1,
    pngApisAgree: mainSamples.every((sample) => sample.pngApisAgree === true),
    reconstructionAgrees: mainSamples.every((sample) => sample.reconstructionAgrees === true),
    textMetricsPlausible: mainSamples.every((sample) => sample.metrics?.width > 1 && sample.metrics?.actualBoundingBoxRight >= 0),
    iframeMatchesMain: loads.every((load) => comparable(load.iframe) && domSignature(load.iframe) === domSignature(load.main?.[0])),
    offscreenMatchesMainPixels: loads.every((load) => comparable(load.offscreen) && load.offscreen.imageDataHash === load.main?.[0]?.imageDataHash),
    workerMatchesOffscreen: loads.every((load) => comparable(load.worker) && comparable(load.offscreen) && offscreenSignature(load.worker) === offscreenSignature(load.offscreen)),
    observedMainSignatures: unique(firstMainByLoad.map(domSignature)),
    contextErrors: loads.flatMap((load) => ["iframe", "offscreen", "worker"]
      .filter((name) => load[name]?.error || load[name]?.unsupported)
      .map((name) => ({ context: name, detail: load[name] })))
  };
}

function compareVariants(realCanvas, spoofedCanvas) {
  const real = realCanvas?.consistency;
  const spoofed = spoofedCanvas?.consistency;
  const realSignature = real?.observedMainSignatures?.[0] ?? null;
  const spoofedSignature = spoofed?.observedMainSignatures?.[0] ?? null;
  const findings = [];
  if (!spoofed?.withinDocumentStable) findings.push("Canvas spoofing changes identical draws within one document");
  if (!spoofed?.reloadStable) findings.push("Canvas spoofing changes output across page reloads");
  if (!spoofed?.restartStable) findings.push("Canvas spoofing changes output across browser restarts with the same Profile");
  if (!spoofed?.pngApisAgree) findings.push("Canvas spoofing makes toDataURL and toBlob disagree");
  if (!spoofed?.reconstructionAgrees) findings.push("Canvas spoofing changes pixel reads again after putImageData reconstruction");
  if (!spoofed?.textMetricsPlausible) findings.push("Canvas spoofing returns implausible text metrics for ordinary rendered text");
  if (!spoofed?.iframeMatchesMain) findings.push("Canvas spoofing differs between the main document and same-origin iframe");
  if (!spoofed?.offscreenMatchesMainPixels) findings.push("Canvas spoofing differs between DOM Canvas and OffscreenCanvas pixel reads");
  if (!spoofed?.workerMatchesOffscreen) findings.push("Canvas spoofing differs between main-thread and Worker OffscreenCanvas");
  const realSample = realCanvas?.runs?.[0]?.loads?.[0]?.main?.[0];
  const spoofedSample = spoofedCanvas?.runs?.[0]?.loads?.[0]?.main?.[0];
  const selectivePngModification = Boolean(realSample && spoofedSample
    && realSample.blobBytesHash === spoofedSample.blobBytesHash
    && realSample.dataUrlBytesHash !== spoofedSample.dataUrlBytesHash);
  if (selectivePngModification) findings.push("toBlob stayed equal to the real Canvas while toDataURL changed, exposing selective API modification");
  if (findings.length === 0 && realSignature !== spoofedSignature) {
    findings.push("Spoofed output is locally deterministic and cross-context consistent in this probe; detection may rely on output distribution, engine-specific signatures, native behavior, or an untested Canvas operation");
  }
  if (findings.length === 0 && realSignature === spoofedSignature) {
    findings.push("This drawing did not distinguish real and spoofed Canvas output; broader drawing vectors are required before drawing a conclusion");
  }
  return {
    outputChanged: realSignature !== spoofedSignature,
    selectivePngModification,
    realMainSignature: realSignature,
    spoofedMainSignature: spoofedSignature,
    findings,
    limitation: "A local consistency probe can identify contradictions but cannot prove that a Canvas implementation will pass a remote risk engine."
  };
}

function domSignature(sample) {
  if (!sample) return "missing";
  return JSON.stringify({
    imageDataHash: sample.imageDataHash,
    dataUrlBytesHash: sample.dataUrlBytesHash,
    blobBytesHash: sample.blobBytesHash,
    reconstructedPngHash: sample.reconstructedPngHash,
    reconstructedImageDataHash: sample.reconstructedImageDataHash,
    metrics: sample.metrics
  });
}

function offscreenSignature(sample) {
  if (!sample) return "missing";
  return JSON.stringify({
    imageDataHash: sample.imageDataHash,
    blobBytesHash: sample.blobBytesHash,
    reconstructedPngHash: sample.reconstructedPngHash,
    reconstructedImageDataHash: sample.reconstructedImageDataHash,
    metrics: sample.metrics
  });
}

function throwIfAborted(signal) {
  if (!signal?.aborted) return;
  const error = new Error(signal.reason instanceof Error ? signal.reason.message : "operation cancelled");
  error.name = "AbortError";
  throw error;
}

function comparable(value) {
  return Boolean(value && !value.error && !value.unsupported);
}

function unique(values) {
  return [...new Set(values)];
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
