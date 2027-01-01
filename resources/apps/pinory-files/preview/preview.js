import { enableHtmlPreviewNavigation } from "../../../extension-runtime/html-preview-navigation.mjs";
import { appTranslations } from "../../../extension-runtime/localization.mjs";
import { catalogs } from "../ui/locale-index.ts";
const main = document.querySelector("main");
const maxTextBytes = 256 * 1024;
const maxDocxBytes = 10 * 1024 * 1024;
const allowedTags = new Set([
  "A", "B", "BLOCKQUOTE", "BR", "CODE", "DEL", "DIV", "EM", "H1", "H2", "H3", "H4", "H5", "H6",
  "HR", "I", "IMG", "LI", "OL", "P", "PRE", "S", "SMALL", "SPAN", "STRONG", "SUB", "SUP",
  "TABLE", "TBODY", "TD", "TH", "THEAD", "TR", "U", "UL",
]);
let source, fragment, renderGeneration = 0, markdownLoader, sourceController;
let element;

const translations = appTranslations(catalogs);
const labels = [];
let locale = translations.language();
let text = translations.textFor(locale);
function localize(update) {
  labels.push(update);
  update(text);
  return () => update(text);
}
function showMessage(key) {
  element = document.createElement("p");
  element.className = "preview-message";
  const message = element;
  localize(t => { message.textContent = t(key); });
  main.replaceChildren(element);
}
function resourcePrefix(url) {
  return new URL(url).pathname.match(/^\/api\/apps\/preview-resource\/[^/]+\//)?.[0] ?? "";
}
function safeImageUrl(value, baseUrl) {
  if (/^data:image\/(?:png|jpeg|gif|webp|svg\+xml);/i.test(value)) return value;
  try {
    const base = new URL(baseUrl), resolved = new URL(value, base);
    const prefix = resourcePrefix(baseUrl);
    return resolved.origin === base.origin && prefix && resolved.pathname.startsWith(prefix) ? resolved.href : "";
  } catch { return ""; }
}
function copySafeNodes(nodes, baseUrl) {
  const result = document.createDocumentFragment();
  for (const node of nodes) {
    if (node.nodeType === Node.TEXT_NODE) {
      result.append(document.createTextNode(node.nodeValue ?? ""));
      continue;
    }
    if (!(node instanceof Element)) continue;
    const tag = node.tagName;
    if (!allowedTags.has(tag)) {
      if (!["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "SVG", "MATH"].includes(tag))
        result.append(copySafeNodes(node.childNodes, baseUrl));
      continue;
    }
    const clean = document.createElement(tag.toLowerCase());
    if (tag === "IMG") {
      const src = safeImageUrl(node.getAttribute("src") ?? "", baseUrl);
      if (!src) continue;
      clean.setAttribute("src", src);
      clean.setAttribute("alt", node.getAttribute("alt") ?? "");
      clean.setAttribute("loading", "lazy");
      clean.setAttribute("referrerpolicy", "no-referrer");
    }
    if (tag === "TD" || tag === "TH") {
      for (const name of ["colspan", "rowspan"]) {
        const value = node.getAttribute(name);
        if (value && /^[1-9]\d?$/.test(value)) clean.setAttribute(name, value);
      }
    }
    if (tag === "OL") {
      const start = node.getAttribute("start");
      if (start && /^-?\d{1,6}$/.test(start)) clean.setAttribute("start", start);
    }
    clean.append(copySafeNodes(node.childNodes, baseUrl));
    result.append(clean);
  }
  return result;
}
function showHtml(c, html, baseUrl) {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  const article = document.createElement("article");
  article.className = "preview-document";
  article.append(copySafeNodes(parsed.body.childNodes, baseUrl));
  main.replaceChildren(article);
}
async function readText(c, signal, request) {
  const headers = c.size > maxTextBytes ? { Range: `bytes=0-${maxTextBytes - 1}` } : undefined;
  const response = await fetch(c.url, { headers, signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const value = await response.text();
  if (request !== renderGeneration) return;
  const markdown = /\.mdx?$/i.test(c.name) || c.mimeType === "text/markdown";
  if (markdown) {
    markdownLoader ??= import("markdown-it").then(module => {
      const Parser = module.default;
      return new Parser({ html: false, linkify: true, breaks: true });
    });
    const parser = await markdownLoader;
    if (request !== renderGeneration) return;
    showHtml(c, parser.render(value), c.url);
  } else {
    const pre = document.createElement("pre");
    pre.className = "preview-source";
    pre.textContent = value;
    main.replaceChildren(pre);
    if (c.line && c.line > 1) pre.scrollTop = (c.line - 1) * 22;
  }
  if (c.size > maxTextBytes) {
    const note = document.createElement("small");
    note.className = "preview-truncated";
    localize(t => { note.textContent = t("previewTruncated"); });
    main.append(note);
  }
}
async function readDocx(c, signal, request) {
  if (c.size > maxDocxBytes) {
    showMessage("previewDocxTooLarge");
    return;
  }
  const response = await fetch(c.url, { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const imported = await import("mammoth");
  if (request !== renderGeneration) return;
  const mammoth = imported.default ?? imported;
  const buffer = await response.arrayBuffer();
  const converted = await mammoth.convertToHtml({ arrayBuffer: buffer }, { convertImage: mammoth.images.dataUri });
  if (request !== renderGeneration) return;
  showHtml(c, converted.value, c.url);
}
async function render(c, request, signal) {
  if (c.mimeType === "text/html") {
    element = document.createElement("iframe");
    element.title = c.name;
    element.setAttribute("sandbox", "allow-scripts");
    element.referrerPolicy = "no-referrer";
    const bar=document.createElement("nav");
    bar.className="preview-history";bar.hidden=true;
    const control=(key,symbol,action)=>{
      const button=document.createElement("button");
      button.type="button";button.textContent=symbol;
      localize(t => { button.title = button.ariaLabel = t(key); });
      button.onclick=action;bar.append(button);return button;
    };
    const back=control("back","←",()=>nav.back());
    const forward=control("previewForward","→",()=>nav.forward());
    const status=document.createElement("span");status.setAttribute("role","status");bar.append(status);
    let pageError = false;
    const updateStatus = localize(t => { status.textContent = pageError ? t("previewPageFailed") : ""; });
    const entry=c.url+(c.fragment?`#${encodeURIComponent(c.fragment)}`:"");
    const nav=enableHtmlPreviewNavigation(element,entry,state=>{
      bar.hidden=!(state.back||state.forward||state.error);
      back.disabled=!state.back;forward.disabled=!state.forward;
      pageError = Boolean(state.error);
      updateStatus();
    });
    signal.addEventListener("abort",()=>nav.dispose(),{once:true});
    element.src=entry;
    main.replaceChildren(bar,element);
  } else if (c.mimeType.startsWith("image/")) {
    const image = document.createElement("img");
    image.alt = c.name;
    image.addEventListener("error", () => showMessage("previewFailed"), { once: true, signal });
    image.src = c.url;
    const zoom = document.createElement("button");
    zoom.type = "button";
    localize(t => { zoom.title = zoom.ariaLabel = t("previewToggleActualSize"); });
    zoom.className = "preview-image";
    zoom.onclick = () => image.classList.toggle("actual");
    zoom.append(image);
    element = image;
    main.replaceChildren(zoom);
  } else if (c.mimeType.startsWith("audio/") || c.mimeType.startsWith("video/")) {
    const media = document.createElement(c.mimeType.startsWith("audio/") ? "audio" : "video");
    media.controls = true;
    media.preload = "metadata";
    media.src = c.url;
    element = media;
    main.replaceChildren(media);
  } else if (c.mimeType === "application/pdf") {
    const frame = document.createElement("iframe");
    frame.title = c.name;
    frame.referrerPolicy = "no-referrer";
    frame.src = c.url;
    element = frame;
    main.replaceChildren(frame);
  } else if (c.mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" || /\.docx$/i.test(c.name)) {
    await readDocx(c, signal, request);
  } else if (c.mimeType.startsWith("text/") || /\.(?:bash|c|cmd|cpp|cs|css|csv|env|go|h|hpp|java|js|json|jsonl|jsx|kt|less|log|md|mdx|mjs|ps1|py|pyi|rb|rs|scss|sh|sql|swift|toml|ts|tsx|txt|xml|yaml|yml)$/i.test(c.name) ||
    /^(?:dockerfile.*|makefile|gnumakefile|\.env.*)$/i.test(c.name)) {
    await readText(c, signal, request);
  } else {
    showMessage("previewUnsupportedType");
  }
}

window.addEventListener("message", event => {
  if (event.source !== parent || event.data?.type !== "pinory/document-preview") return;
  const c = event.data.context;
  const nextLocale = translations.language(c.locale);
  if (locale !== nextLocale) {
    locale = nextLocale;
    text = translations.textFor(locale);
    for (const update of labels) update(text);
  }
  document.documentElement.lang = locale;
  if (source !== c.url || fragment !== c.fragment) {
    sourceController?.abort();
    sourceController = new AbortController();
    labels.length = 0;
    source = c.url;
    fragment = c.fragment;
    document.title = c.name;
    const request = ++renderGeneration;
    void render(c, request, sourceController.signal).catch(() => {
      if (request !== renderGeneration) return;
      showMessage("previewFailed");
    });
  }
  if (!c.active && element instanceof HTMLMediaElement) element.pause();
});

parent.postMessage({ type: "pinory/document-preview-ready" }, "*");
