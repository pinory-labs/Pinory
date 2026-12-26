import { appAssetTransport, readPackagedAsset, type AppAssetTransfer } from "../../../resources/extension-runtime/app-assets.ts";

/** Fetch in the workspace's cache partition without giving the frame the
 * workspace origin, cookies, or access to other HTTP routes. */
export function servePackagedAssets(frame: Window, base: URL, signal: AbortSignal): void {
  const requests = new Map<MessagePort, AbortController>();
  const close = (port: MessagePort) => { requests.delete(port); port.close(); };
  const drain = () => {
    for (const [port, controller] of requests) { controller.abort(); port.close(); }
    requests.clear();
  };
  signal.addEventListener("abort", drain, { once: true });
  window.addEventListener("message", event => {
    if (event.source !== frame || event.origin !== "null" || event.data?.type !== appAssetTransport || event.ports.length !== 1) return;
    const port = event.ports[0]!;
    const { path, contentType, progress } = event.data;
    const send = (result: AppAssetTransfer) => port.postMessage(result, "bytes" in result ? [result.bytes] : []);
    if (typeof path !== "string" || path.length > 2048 || (contentType !== undefined && (typeof contentType !== "string" || contentType.length > 128))
      || requests.size >= 8) {
      send({ error: "App asset request not accepted" }); close(port); return;
    }
    const controller = new AbortController();
    requests.set(port, controller);
    port.onmessage = ({ data }) => { if (data === "cancel") controller.abort(); };
    port.onmessageerror = () => controller.abort();
    void readPackagedAsset(base, path, { signal: controller.signal, contentType,
      onProgress: progress === true ? value => send({ progress: value }) : undefined,
    }).then(bytes => {
      if (!controller.signal.aborted) send({ bytes });
    }).catch(error => {
      if (!controller.signal.aborted) send({ error: error instanceof Error ? error.message : "App asset load failed" });
    }).finally(() => close(port));
  }, { signal });
}
