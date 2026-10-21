type ResourceCsp = { connectDomains?: string[]; resourceDomains?: string[]; frameDomains?: string[]; baseUriDomains?: string[] };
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
export function renderAppResource(html: string, baseUrl: string, metadata: { csp?: ResourceCsp } = {}, apiBaseUrl = baseUrl): string {
  const base = new URL(baseUrl); base.search = ""; base.hash = "";
  const apiBase = new URL(apiBaseUrl); apiBase.search = ""; apiBase.hash = "";
  if (!["http:", "https:"].includes(base.protocol) || !["http:", "https:"].includes(apiBase.protocol)) throw new Error("Invalid App asset base");
  const directory = new URL(".", base).href, business = new URL("_api/", new URL(".", apiBase).href).href;
  const resources = [directory, ...origins(metadata.csp?.resourceDomains)].join(" ");
  const connects = [directory, business, ...origins(metadata.csp?.connectDomains)].join(" ");
  const frames = ["blob:", ...origins(metadata.csp?.frameDomains)].join(" ");
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
  const policy = `default-src 'none'; script-src 'nonce-${nonce}' ${resources}; style-src 'unsafe-inline' ${resources}; img-src data: blob: ${resources} ${business}; media-src blob: ${resources} ${business}; font-src ${resources}; connect-src ${connects}; frame-src ${frames}; object-src 'none'; base-uri ${base.origin} ${origins(metadata.csp?.baseUriDomains).join(" ")}; form-action 'none'`;
  const prefix = `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(policy)}"><meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover"><base href="${escapeAttribute(base.href)}">`;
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
    return withPrefix.replace(/<\/head>/i, `${scrollBoundary}${mobileInputZoomGuard}${inputFocus}</head>`);
  }
  return `<!doctype html><html><head>${prefix}${scrollBoundary}${mobileInputZoomGuard}${inputFocus}</head><body>${content}</body></html>`;
}
