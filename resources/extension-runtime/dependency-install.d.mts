import type { SourcePolicy } from "./download-sources.mjs";

export function planInstall(options: {
  packageRoot: string; language: "node" | "python"; lockBytes: Buffer;
  pythonWheelhouse?: string; runtime: { version?: string }; platform?: string; arch?: string;
  offline?: boolean; verify?: boolean; policy?: SourcePolicy | null;
}): Promise<{ missing: string[]; download(directory: string, download: (url: string, init?: RequestInit) => Promise<Response>,
  onProgress?: (progress: import("./runtime-manager.mjs").PreparationProgress) => void): Promise<void> }>;
