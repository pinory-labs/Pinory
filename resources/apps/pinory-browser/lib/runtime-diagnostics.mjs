import { isProcessAlive } from "./file-lock.mjs";

export function fingerprintCanvasIssue({ mode, version, disableSpoofing = ["canvas"] } = {}) {
  if (mode !== "fingerprint" || version !== "150.0.7871.186" || disableSpoofing.includes("canvas")) return undefined;
  return {
    id: "fingerprint-150-canvas-readback",
    message: "指纹 Chromium 150.0.7871.186 存在 Canvas 像素读取导致渲染进程崩溃的上游缺陷。可由用户选择 Canvas 使用运行环境真实值；不会自动更改账号策略。",
    url: "https://github.com/adryfish/fingerprint-chromium/issues/104"
  };
}

/** Bounded local facts only: no page evaluation, network probe or Profile scan. */
export function runtimeFailureContext(runtime) {
  if (!runtime) return undefined;
  return {
    platform: process.platform,
    mode: runtime.mode,
    version: runtime.browserVersion,
    processAlive: Number.isInteger(runtime.pid) ? isProcessAlive(runtime.pid) : undefined,
    ...(runtime.exit ? { exitCode: runtime.exit.code, exitSignal: runtime.exit.signal } : {}),
    ...(runtime.knownIssue ? { knownIssue: runtime.knownIssue } : {})
  };
}
