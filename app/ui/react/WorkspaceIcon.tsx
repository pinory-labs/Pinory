import type { AppDeclaration } from "../../shared/apps";
import { appIconShapes, isAppIconName } from "../../shared/app-icons";

export function WorkspaceIcon({ kind }: { kind: "left-panel" | "right-panel" }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d={kind === "left-panel" ? "M9 3v18" : "M15 3v18"} /></svg>;
}

export function AppIconGlyph({icon}: {icon?:string}) {
  return isAppIconName(icon) ? <svg aria-hidden="true" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"
    dangerouslySetInnerHTML={{ __html: appIconShapes[icon] }} /> : null;
}
export function AppIcon({ icon }: { icon?: AppDeclaration["icon"] }) {
  const name = isAppIconName(icon) ? icon : "app";
  return <span className={`app-icon app-icon-${name}`} aria-hidden="true"><AppIconGlyph icon={name}/></span>;
}
