export type ClientEnvironment = {
  locale: string; timezone: string; userAgent: string; platform: string;
  cores?: number; memoryGiB?: number;
  fingerprintPlatform?: "windows" | "linux" | "macos";
  screen: { width: number; height: number; pixelRatio: number };
  viewport: { width: number; height: number };
  rendering: { canvas: { probe: string; hash: string; length: number } | null;
    webgl: { version: string; vendor: string; renderer: string; extensionCount: number; maxTextureSize: number } | null };
};
export function detectClientEnvironment(): ClientEnvironment;
