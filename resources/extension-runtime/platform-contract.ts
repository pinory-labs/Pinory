/** Public platform contract. Coordinates are CSS pixels relative to the App frame. */
export const PLATFORM_VERSION = "1.0" as const;
export const PLATFORM_CAPABILITIES = ["layout", "navigation", "launch", "files", "fileSharing", "activity", "agent", "inference", "badge", "install", "theme", "dataDirectories"] as const;
export type PlatformCapability = typeof PLATFORM_CAPABILITIES[number];
export type CapabilityState = { supported: boolean; available: boolean; reason?: string; limits?: Record<string, number | string | boolean> };
export type PlatformCapabilities = { version: typeof PLATFORM_VERSION; capabilities: Record<PlatformCapability, CapabilityState> };
export type PlatformRect = { x: number; y: number; width: number; height: number };
export type PlatformInsets = { top: number; right: number; bottom: number; left: number };
export type AppLayout = {
  width: number; height: number; devicePixelRatio: number; orientation: "portrait" | "landscape";
  safeArea: PlatformInsets; capsule: PlatformRect | null; usableRect: PlatformRect;
  visibleRect: PlatformRect;
  /** Presence is independent of frame size. Height is overlap in this frame,
   * not the system keyboard's total height; visible=true,height=0 is valid.
   * visibleRect/usableRect already exclude clipping: do not subtract it again. */
  keyboard: { visible: boolean; height: number }; mode: "safe" | "immersive";
};
export type AppOpenTarget = { projectId?: string; packageId: string; viewId: string; data?: Record<string, unknown> };
export type ActivityTarget = { viewId?: string; data?: Record<string, unknown>; sessionId?: string; agentId?: string };
export type ActivityInput = {
  id: string; title: string; detail?: string; status: "running" | "completed" | "failed" | "cancelled";
  progress?: number; unread?: boolean; target?: ActivityTarget;
  /** A known Agent work ID uses the same row; it never launches a second request. */
  agentWorkId?: string;
};
export type PlatformOwner = { projectId: string; packageId: string; kind: "app" | "plugin" };
export type ActivityItem = ActivityInput & PlatformOwner & { key: string; updatedAt: number; unread: boolean; cancellable: boolean };
export type PlatformFile = { name: string; mimeType: string; size: number; contentBase64: string; path?: string; version?: string };
export type FileSelection = { cancelled: true } | { cancelled: false; file: PlatformFile };
export type FileSaveResult = { status: "saved"; path: string; version: string } | { status: "cancelled" } | { status: "download-started"; name: string };
export type BadgeResult = { status: "updated" | "unsupported" | "not-enabled" | "failed"; reason?: string };
export type AppLaunch = { id: string; projectId: string; packageId: string; viewId: string; name: string; url: string; agentId: string; sessionId: string; sessionPending: boolean };
