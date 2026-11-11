import type { AppDeclaration } from "../../shared/apps";
import { appIconShapes } from "../../shared/app-icons";
import { ThemeToggleIcon } from "./ThemeToggleIcon";

export function WorkspaceIcon({ kind, dark }: { kind: "theme" | "left-panel" | "right-panel"; dark?: boolean }) {
  if (kind === "theme") return <ThemeToggleIcon dark={Boolean(dark)} />;
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d={kind === "left-panel" ? "M9 3v18" : "M15 3v18"} /></svg>;
}

export function AppIcon({ icon = "app" }: { icon?: AppDeclaration["icon"] }) {
  return <span className={`app-icon app-icon-${icon}`} aria-hidden="true"><svg viewBox="0 0 24 24"
    dangerouslySetInnerHTML={{ __html: appIconShapes[icon] || appIconShapes.app }} /></span>;
}
