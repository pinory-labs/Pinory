import { createAppClient } from "../../../../../resources/extension-runtime/app-client.ts";
import { loadAppAsset } from "../../../../../resources/extension-runtime/app-assets.ts";

const draft = document.querySelector("#draft");
const status = document.querySelector("#status");
const filename = document.querySelector("#filename");
const open = document.querySelector("#open");
const uppercase = document.querySelector("#uppercase");
const save = document.querySelector("#save");
const saveAs = document.querySelector("#save-as");
const engineStatus = document.querySelector("#engine-status");
const engineMessage = document.querySelector("#engine-message");
const engineProgress = document.querySelector("#engine-progress");
const engineBytes = document.querySelector("#engine-bytes");
const retryEngine = document.querySelector("#retry-engine");
const maxBytes = 15 * 1024 * 1024;
const assets = ["./worker.js", "./uppercase.wasm"];

// One reactor per view. Only the active request owns transferred input bytes.
class TextWorker {
  #worker;
  #pending;
  #closed = false;
  #startup = new AbortController();

  async ready(onProgress, initializing) {
    let url;
    try {
      const [script, bytes] = await Promise.all(assets.map((path, index) => loadAppAsset(path, {
        signal: this.#startup.signal, contentType: index ? "application/wasm" : "text/javascript",
        onProgress: progress => onProgress(index, progress),
      }).then(buffer => {
        onProgress(index, { received: buffer.byteLength, total: buffer.byteLength });
        return buffer;
      })));
      this.#startup.signal.throwIfAborted();
      initializing();
      url = URL.createObjectURL(new Blob([script], { type: "text/javascript" }));
      this.#worker = new Worker(url);
      this.#worker.onmessage = ({ data }) => this.#pending?.(data);
      this.#worker.onerror = () => this.close(new Error("Worker failed to start or execute"));
      this.#worker.onmessageerror = () => this.close(new Error("Worker response could not be decoded"));
      const response = await this.#call({ type: "init", bytes }, [bytes]);
      if (!response.ready) throw new Error("Worker initialization failed");
    } catch (error) { this.close(error); throw error; }
    finally { if (url) URL.revokeObjectURL(url); }
  }

  async uppercase(input) {
    const bytes = new TextEncoder().encode(input);
    if (bytes.byteLength > maxBytes) throw new Error("File exceeds 15 MB");
    const result = await this.#call({ type: "uppercase", bytes }, [bytes.buffer]);
    return new TextDecoder().decode(result.bytes);
  }

  #call(message, transfers) {
    if (this.#closed || !this.#worker || this.#pending) throw new Error("Worker unavailable or busy");
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => this.close(new Error("Worker did not respond")), 15000);
      this.#pending = (data, error) => {
        clearTimeout(timeout);
        this.#pending = undefined;
        if (error || data.error) reject(error ?? new Error(data.error));
        else resolve(data);
      };
      try { this.#worker.postMessage(message, transfers); }
      catch (error) { this.#pending(undefined, error); }
    });
  }

  close(error = new Error("View closed")) {
    this.#closed = true;
    this.#startup.abort(error);
    this.#worker?.terminate();
    this.#worker = undefined;
    this.#pending?.(undefined, error);
  }
}

let worker;
let closed = false;
let source;
let ready = false;
let workerReady = false;
let busy = false;
let savedText = "";

function closeView() { closed = true; worker?.close(); }
function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 ** 2 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 ** 2).toFixed(1)} MB`;
}
async function startEngine() {
  const transfers = assets.map(() => ({ received: 0, total: undefined }));
  retryEngine.hidden = true;
  engineMessage.textContent = "Downloading the editor engine...";
  engineProgress.removeAttribute("value");
  engineProgress.hidden = false;
  engineBytes.textContent = "";
  const reveal = setTimeout(() => { if (!closed) engineStatus.hidden = false; }, 200);
  worker = new TextWorker();
  try {
    const limits = (await client.runtimeCapabilities())?.capabilities.dedicatedWorker?.limits;
    if (limits?.wasmBlobClassic !== true) {
      throw new Error(`WASM in a classic Worker is unavailable${limits?.wasmBlobClassicFailure ? ` (${limits.wasmBlobClassicFailure})` : ""}`);
    }
    await worker.ready((index, progress) => {
      transfers[index] = progress;
      const received = transfers.reduce((sum, file) => sum + file.received, 0);
      const total = transfers.every(file => file.total !== undefined) && transfers.reduce((sum, file) => sum + file.total, 0);
      const percent = total ? Math.min(100, Math.floor(received / total * 100)) : undefined;
      if (percent === undefined) engineProgress.removeAttribute("value");
      else engineProgress.value = percent;
      engineBytes.textContent = total ? `${formatBytes(received)} / ${formatBytes(total)} (${percent}%)` : formatBytes(received);
    }, () => {
      engineMessage.textContent = "Initializing the editor engine...";
      engineProgress.hidden = true;
      engineBytes.textContent = "";
    });
    workerReady = true;
    engineStatus.hidden = true;
    if (status.textContent === "Preparing editor...") status.textContent = "Ready";
  } catch (error) {
    if (closed) return;
    engineStatus.hidden = false;
    engineProgress.hidden = true;
    engineBytes.textContent = "";
    engineMessage.textContent = error.message;
    if (status.textContent === "Preparing editor...") status.textContent = "";
    retryEngine.hidden = false;
  } finally { clearTimeout(reveal); render(); }
}
retryEngine.onclick = () => { status.textContent ||= "Preparing editor..."; void startEngine(); };

function render() {
  filename.textContent = source?.path ?? source?.name ?? "Untitled";
  draft.disabled = open.disabled = saveAs.disabled = !ready || busy;
  uppercase.disabled = !workerReady || busy;
  save.disabled = !ready || busy || !source?.path;
}
async function run(operation) {
  if (busy) throw new Error("Wait for the current operation");
  busy = true;
  status.textContent = "";
  render();
  try { await operation(); }
  finally { busy = false; render(); }
}
function action(button, operation) {
  button.onclick = () => void run(operation).catch(error => { status.textContent = error.message; });
}
async function load(reference, signal) {
  const file = await client.files.read(reference.path, {}, { signal, onprogress: ({ progress, total }) => {
    status.textContent = total ? `Opening (${Math.floor(progress * 100 / total)}%)...` : "Opening...";
  } });
  if (file.size > maxBytes) {
    await file.body.cancel();
    throw new Error("This text editor cannot edit more than 15 MiB");
  }
  const value = new TextDecoder("utf-8", { fatal: true }).decode(await new Response(file.body).arrayBuffer());
  signal?.throwIfAborted();
  draft.value = value;
  source = { name: reference.name, path: reference.path, version: file.version };
  savedText = draft.value;
  status.textContent = "Opened";
  markDraft();
}
function markDraft() {
  void client.dirty(draft.value !== savedText).catch(() => {});
}
function requireCleanDraft() {
  if (draft.value !== savedText) throw new Error("Save the current draft before opening another file");
}
const client = createAppClient({
  name: "Text Workbench",
  init: () => {},
  lifecycle: event => { if (event.type === "closed") closeView(); },
  onOpenDocument: (document, signal) => run(async () => {
    requireCleanDraft();
    if (document.type !== "file") throw new Error("Choose a text file");
    await load(document, signal);
  }),
});
addEventListener("pagehide", event => { if (!event.persisted) closeView(); });

action(open, async () => {
  requireCleanDraft();
  const result = await client.files.select();
  if (!result.cancelled) await load(result.file);
});
action(uppercase, async () => {
  draft.value = await worker.uppercase(draft.value);
  markDraft();
  status.textContent = "Converted";
});
async function persist(asNew) {
  const content = new Blob([draft.value], { type: "text/plain" });
  if (content.size > maxBytes) throw new Error("This text editor cannot edit more than 15 MiB");
  const options = { onprogress: ({ progress, total }) => {
    status.textContent = total ? `Saving (${Math.floor(progress * 100 / total)}%)...` : "Saving...";
  } };
  const result = asNew ? await client.files.saveAs({ name: source?.name ?? "untitled.txt", content }, options)
    : await client.files.save({ content, path: source.path, version: source.version }, options);
  if (result.status === "cancelled") { status.textContent = "Save cancelled"; return; }
  if (result.status === "download-started") { status.textContent = "Downloaded a copy"; return; }
  source = { name: result.path.split("/").at(-1), path: result.path, version: result.version };
  savedText = draft.value;
  markDraft();
  status.textContent = "Saved";
}
action(save, () => persist(false));
action(saveAs, () => persist(true));
draft.oninput = markDraft;

try {
  await client.ready;
  ready = true;
  render();
  await startEngine();
} catch (error) { status.textContent = error.message; }
finally { render(); }
