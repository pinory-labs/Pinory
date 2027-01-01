import { APP_RUNTIME_CONTRACT_VERSION, type AppRuntimeDeclaration } from "../../resources/extension-runtime/app-runtime-contract.ts";
import { appAssetTransport } from "../../resources/extension-runtime/app-assets.ts";
import { appBinaryFileEndpoint } from "../../resources/extension-runtime/app-binary-file-contract.ts";

type ResourceCsp = { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] };
type AppResourceHost = { assetTransport?: boolean; fileTransfers?: boolean };
const escapeAttribute = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
function origins(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 64) throw new Error("Invalid MCP App CSP domains");
  return value.map(item => {
    if (typeof item !== "string" || !/^(https?|wss?):\/\/[a-zA-Z0-9.*:[\]-]+\/?$/.test(item)) throw new Error("CSP domain must be an HTTP or WebSocket origin");
    const url = new URL(item); if (url.username || url.password) throw new Error("Invalid CSP origin");
    return url.origin;
  });
}
/** Render resource metadata in the sandboxed document, including srcdoc views. */
export function renderAppResource(html: string, baseUrl: string, metadata: { csp?: ResourceCsp } = {}, apiBaseUrl = baseUrl, runtime?: AppRuntimeDeclaration, host: AppResourceHost = {}): string {
  const base = new URL(baseUrl); base.search = ""; base.hash = "";
  const apiBase = new URL(apiBaseUrl); apiBase.search = ""; apiBase.hash = "";
  if (!["http:", "https:"].includes(base.protocol) || !["http:", "https:"].includes(apiBase.protocol)) throw new Error("Invalid App asset base");
  const directory = new URL(".", base).href, business = new URL("_api/", new URL(".", apiBase).href).href;
  // WebSockets do not inherit the HTTP scheme in CSP. Permit only this live
  // view's business prefix, using the public transport (including HTTPS proxies).
  const businessSocket = new URL(business);
  businessSocket.protocol = businessSocket.protocol === "https:" ? "wss:" : "ws:";
  const resources = [directory, ...origins(metadata.csp?.resourceDomains)].join(" ");
  const connects = [directory, business, businessSocket.href,
    ...(host.fileTransfers ? [new URL(appBinaryFileEndpoint, apiBase).href] : []),
    ...origins(metadata.csp?.connectDomains)].join(" ");
  const frames = ["blob:", ...origins(metadata.csp?.frameDomains)].join(" ");
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const requested = new Set([...(runtime?.requiredCapabilities ?? []), ...(runtime?.optionalCapabilities ?? [])]);
  const workerPolicy = requested.has("dedicatedWorker") ? "blob:" : "'none'";
  const wasmPolicy = requested.has("wasm") ? " 'wasm-unsafe-eval'" : "";
  const policy = `default-src 'none'; script-src 'nonce-${nonce}'${wasmPolicy} ${resources}; style-src 'unsafe-inline' ${resources}; img-src data: blob: ${resources} ${business}; media-src blob: ${resources} ${business}; font-src ${resources}; connect-src ${connects}; frame-src ${frames}; object-src 'none'; base-uri ${base.origin} ${origins(metadata.csp?.baseUriDomains).join(" ")}; form-action 'none'; worker-src ${workerPolicy}`;
  // Native dialogs are disabled in the App sandbox. Install before App scripts,
  // keep their synchronous cancellation results and never forward arguments.
  const blockedDialogs = `<script nonce="${nonce}">(() => {
    const guard = (method, result) => {
      let nextNotice = 0;
      return () => {
        const now = performance.now();
        if (now >= nextNotice) {
          nextNotice = now + 8000;
          parent.postMessage({ type: 'pinory:blocked-dialog', method }, '*');
        }
        return result;
      };
    };
    window.alert = guard('alert', undefined);
    window.confirm = guard('confirm', false);
    window.prompt = guard('prompt', null);
  })();</script>`;
  const prefix = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><base href="${escapeAttribute(base.href)}">${host.assetTransport ? `<meta name="${appAssetTransport}">` : ""}${blockedDialogs}`;
  // Mobile Safari and Chrome zoom a focused form control when its computed
  // font is below 16px. App resources have their own styles, so this guard is
  // injected after the resource head and uses a high-specificity important
  // rule. It prevents focus zoom while leaving image zoom gestures available.
  const mobileInputZoomGuard = `<style id="pinory-mobile-input-zoom-guard">@media (max-width: 980px) and (pointer: coarse), (max-width: 980px) and (hover: none) { html body :is(input:not([type="checkbox"]):not([type="radio"]), select, textarea) { font-size: 16px !important; -webkit-text-size-adjust: 100%; } }</style>`;
  // Host styles cannot cross the sandbox. Apply the same boundary policy to
  // each App's root and nested scrollers, including content added later.
  // This leaves scrolling and touch gestures intact; explicitly authored App
  // policies can override this zero-specificity default.
  const scrollBoundary = `<style id="pinory-app-scroll-boundary">:where(*) { overscroll-behavior: none; }</style>`;
  // The asset <base> would turn a plain #fragment link in srcdoc into a full
  // navigation to the asset endpoint. Keep document fragments within the
  // current view, preserving SPA state and the existing AppBridge connection.
  // Routers that already handled the click and explicit external targets win.
  const fragmentNavigation = `<script nonce="${nonce}">document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target?.closest?.('a[href]');
    const href = anchor?.getAttribute('href');
    if (!href?.startsWith('#') || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    event.preventDefault();
    location.hash = href;
  });</script>`;
  // The sandbox prevents the host from inspecting activeElement. Report only
  // text-input focus, never input values, through a host-owned bridge that also
  // works with Apps built against older SDKs. The host validates event.source.
  const inputFocus = `<script nonce="${nonce}">(() => {
    let previous;
    const report = () => {
      let element = document.activeElement;
      while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
      const focused = !!element && (element.isContentEditable ||
        ((element.tagName === 'TEXTAREA' || (element.tagName === 'INPUT' &&
          /^(text|search|email|url|tel|password|number)$/.test(element.type))) &&
          !element.readOnly && !element.disabled && element.inputMode !== 'none'));
      if (focused !== previous) { previous = focused; parent.postMessage({type:'pinory:input-focus', focused}, '*'); }
    };
    document.addEventListener('focusin', report, true);
    document.addEventListener('focusout', () => setTimeout(report, 0), true);
    addEventListener('pageshow', report);
    report();
  })();</script>`;
  // Host-selected asset base and policy must precede package markup. Nonces
  // allow bundled inline modules without opening arbitrary inline execution.
  const content = html
    .replace(/<meta\b(?=[^>]*\bname\s*=\s*(?:"viewport"|'viewport'|viewport))[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "")
    .replace(/<script\b([^>]*)>/gi, (_, attrs: string) => `<script${attrs.replace(/\snonce\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")} nonce="${nonce}">`);
  if (/<head(?:\s[^>]*)?>/i.test(content)) {
    const withPrefix = content.replace(/<head(?:\s[^>]*)?>/i, head => `${head}${prefix}`);
    return withPrefix.replace(/<\/head>/i, `${scrollBoundary}${mobileInputZoomGuard}${fragmentNavigation}${inputFocus}</head>`);
  }
  return `<!doctype html><html><head>${prefix}${scrollBoundary}${mobileInputZoomGuard}${fragmentNavigation}${inputFocus}</head><body>${content}</body></html>`;
}

/** A temporary srcdoc using the App's sandbox policy, without loading any App assets or code. */
export function renderAppRuntimeProbe(baseUrl: string, metadata: { csp?: ResourceCsp } | undefined, apiBaseUrl: string, runtime: AppRuntimeDeclaration, token: string): string {
  if (!/^[a-zA-Z0-9_-]{16,128}$/.test(token)) throw new Error("Invalid runtime probe token");
  const requested = [...new Set([...runtime.requiredCapabilities, ...runtime.optionalCapabilities])];
  // A known-good module exporting answer() = 42. Use it in both execution contexts.
  const wasmBytes = [0,97,115,109,1,0,0,0,1,5,1,96,0,1,127,3,2,1,0,7,10,1,6,97,110,115,119,101,114,0,0,10,6,1,4,0,65,42,11];
  const workerSource = `self.onmessage = async ({ data }) => {
    if (data === null) return self.postMessage({ ready: true });
    if (typeof WebAssembly !== 'object') return self.postMessage({ ready: true, wasm: false, failure: 'BROWSER_UNSUPPORTED' });
    try {
      const { instance } = await WebAssembly.instantiate(data);
      self.postMessage({ ready: true, wasm: instance.exports.answer() === 42 });
    } catch (error) {
      self.postMessage({ ready: true, wasm: false,
        failure: error instanceof WebAssembly.CompileError ? 'HOST_POLICY_BLOCKED' : 'DEVICE_UNAVAILABLE' });
    }
  };`;
  const html = `<!doctype html><html><head></head><body><script>(() => {
    const code = (supported, available, reasonCode, reason, limits) => ({ supported, available, ...(reasonCode ? { reasonCode } : {}), ...(reason ? { reason } : {}), ...(limits ? { limits } : {}) });
    const capabilities = {};
    const wasmBytes = new Uint8Array(${JSON.stringify(wasmBytes)});
    const timeout = (promise, ms) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('probe-timeout')), ms);
      Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
    const probeWorker = async () => {
      if (typeof Worker !== 'function' || typeof Blob !== 'function' || !URL.createObjectURL) return code(false, false, 'BROWSER_UNSUPPORTED', '浏览器不支持 Dedicated Worker');
      const probeType = async type => {
        let url, worker;
        let ready = false;
        try {
          url = URL.createObjectURL(new Blob([${JSON.stringify(workerSource)}], { type: 'text/javascript' }));
          worker = type === 'module' ? new Worker(url, { type }) : new Worker(url);
          const call = data => timeout(new Promise((resolve, reject) => {
            worker.onmessage = event => resolve(event.data);
            worker.onerror = () => reject(new Error('worker-blocked'));
            worker.postMessage(data);
          }), 1000);
          ready = (await call(null)).ready === true;
          if (!ready || !${requested.includes("wasm")}) return { ready };
          const result = await call(wasmBytes);
          return { ready, wasm: result.wasm === true, failure: result.failure };
        } catch (error) {
          return { ready, wasm: false, failure: error?.message === 'probe-timeout' ? 'PROBE_TIMEOUT' : 'HOST_POLICY_BLOCKED' };
        }
        finally { worker?.terminate(); if (url) URL.revokeObjectURL(url); }
      };
      const [classic, module] = await Promise.all([probeType('classic'), probeType('module')]);
      const available = classic.ready || module.ready;
      const failure = [classic, module].every(result => result.failure === 'PROBE_TIMEOUT') ? 'PROBE_TIMEOUT' : 'HOST_POLICY_BLOCKED';
      const wasmLimits = result => ({ available: result.wasm === true, failure: result.wasm ? '': result.failure ?? 'DEVICE_UNAVAILABLE' });
      const classicWasm = wasmLimits(classic), moduleWasm = wasmLimits(module);
      return code(true, available, available ? undefined : failure, available ? undefined : '当前环境未能启动 Blob Worker',
        { blobClassic: classic.ready, blobModule: module.ready, externalUrl: false,
          ...(${requested.includes("wasm")} ? {
            wasmBlobClassic: classicWasm.available, wasmBlobModule: moduleWasm.available,
            ...(classicWasm.failure ? { wasmBlobClassicFailure: classicWasm.failure } : {}),
            ...(moduleWasm.failure ? { wasmBlobModuleFailure: moduleWasm.failure } : {}),
          } : {}),
        });
    };
    const probeStorage = () => new Promise(resolve => {
      if (!globalThis.indexedDB) return resolve(code(false, false, 'BROWSER_UNSUPPORTED', '浏览器不支持 IndexedDB'));
      const name = 'pinory-runtime-probe-' + Math.random().toString(36).slice(2);
      const value = Math.random().toString(36).slice(2);
      let request, settled = false, timer;
      const finish = value => {
        if (settled) { try { request.result?.close(); indexedDB.deleteDatabase(name); } catch {} return; }
        settled = true; clearTimeout(timer);
        try { request?.result?.close(); indexedDB.deleteDatabase(name); } catch {}
        resolve(value);
      };
      try { request = indexedDB.open(name, 1); }
      catch (error) { return finish(code(true, false, error?.name === 'SecurityError' ? 'OPAQUE_ORIGIN_STORAGE' : 'HOST_POLICY_BLOCKED', '当前沙箱无法使用持久浏览器存储')); }
      request.onupgradeneeded = () => request.result.createObjectStore('probe');
      request.onsuccess = () => {
        try {
          const db = request.result, write = db.transaction('probe', 'readwrite');
          write.objectStore('probe').put(value, 'value');
          write.oncomplete = () => {
            try {
              const readTx = db.transaction('probe', 'readonly'), read = readTx.objectStore('probe').get('value');
              let matches = false;
              read.onsuccess = () => { matches = read.result === value; };
              readTx.oncomplete = () => finish(matches ? code(true, true, undefined, undefined, { storage: 'indexedDB' })
                : code(true, false, 'HOST_POLICY_BLOCKED', '当前沙箱的 IndexedDB 写入校验失败'));
              readTx.onerror = () => finish(code(true, false, 'HOST_POLICY_BLOCKED', '当前沙箱无法读取 IndexedDB 测试数据'));
            } catch { finish(code(true, false, 'HOST_POLICY_BLOCKED', '当前沙箱无法读取 IndexedDB 测试数据')); }
          };
          write.onerror = () => finish(code(true, false, 'HOST_POLICY_BLOCKED', '当前沙箱无法写入 IndexedDB'));
        } catch { finish(code(true, false, 'HOST_POLICY_BLOCKED', '当前沙箱无法写入 IndexedDB')); }
      };
      request.onerror = () => finish(code(true, false, request.error?.name === 'SecurityError' ? 'OPAQUE_ORIGIN_STORAGE' : 'HOST_POLICY_BLOCKED', '当前沙箱无法使用 IndexedDB'));
      request.onblocked = () => finish(code(true, false, 'PROBE_TIMEOUT', 'IndexedDB 探测未能及时结束'));
      timer = setTimeout(() => finish(code(true, false, 'PROBE_TIMEOUT', 'IndexedDB 探测超时')), 1200);
    });
    const probeCapability = async name => {
      if (name === 'viewport' || name === 'pauseResume') return code(true, true);
      if (name === 'wasm') {
        try {
          const { instance } = await WebAssembly.instantiate(wasmBytes);
          if (instance.exports.answer() === 42) return code(true, true);
          return code(true, false, 'DEVICE_UNAVAILABLE', 'WebAssembly 测试结果不正确');
        }
        catch { return code(typeof WebAssembly === 'object', false, typeof WebAssembly === 'object' ? 'HOST_POLICY_BLOCKED' : 'BROWSER_UNSUPPORTED', 'WebAssembly 无法在当前页面实例化'); }
      }
      if (name === 'dedicatedWorker') return await probeWorker();
      if (name === 'webgl2') {
        try {
          const canvas = document.createElement('canvas'), gl = canvas.getContext('webgl2');
          if (gl) { gl.getExtension('WEBGL_lose_context')?.loseContext(); return code(true, true); }
          return code(true, false, 'DEVICE_UNAVAILABLE', '当前设备未提供 WebGL 2');
        } catch { return code(true, false, 'DEVICE_UNAVAILABLE', '当前设备未提供 WebGL 2'); }
      }
      if (name === 'webgpu') {
        if (!navigator.gpu) return code(false, false, 'BROWSER_UNSUPPORTED', '浏览器不支持 WebGPU');
        try {
          const adapter = await timeout(navigator.gpu.requestAdapter(), 1200);
          if (!adapter) return code(true, false, 'DEVICE_UNAVAILABLE', '当前设备没有可用的 WebGPU 适配器');
          const device = await timeout(adapter.requestDevice(), 1200);
          device.destroy();
          return code(true, true);
        } catch (error) { return code(true, false, error?.message === 'probe-timeout' ? 'PROBE_TIMEOUT' : 'DEVICE_UNAVAILABLE', '当前设备无法创建 WebGPU 适配器'); }
      }
      if (name === 'persistentBrowserStorage') return await probeStorage();
      if (name === 'crossOriginIsolated') return typeof crossOriginIsolated === 'boolean'
        ? (crossOriginIsolated ? code(true, true) : code(true, false, 'CROSS_ORIGIN_ISOLATION_REQUIRED', '页面未启用跨源隔离'))
        : code(false, false, 'BROWSER_UNSUPPORTED', '浏览器未提供跨源隔离状态');
    };
    const probe = async () => {
      await Promise.all(${JSON.stringify(requested)}.map(async name => { capabilities[name] = await probeCapability(name); }));
      parent.postMessage({ type: 'pinory:runtime-probe', token: ${JSON.stringify(token)}, snapshot: { contractVersion: ${JSON.stringify(APP_RUNTIME_CONTRACT_VERSION)}, adapter: 'web', capabilities } }, '*');
    };
    void probe();
  })();</script></body></html>`;
  return renderAppResource(html, baseUrl, metadata ?? {}, apiBaseUrl, runtime);
}
