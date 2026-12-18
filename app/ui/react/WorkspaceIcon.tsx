import { createContext, useContext, useMemo, useState, type ReactNode } from "react";
import type { AppDefinition } from "../../shared/apps";
import { appIconShapes, isAppIconName } from "../../shared/app-icons";

export function WorkspaceIcon({ kind }: { kind: "left-panel" | "right-panel" }) {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d={kind === "left-panel" ? "M9 3v18" : "M15 3v18"} /></svg>;
}

export function AppIconGlyph({icon}: {icon?:string}) {
  return isAppIconName(icon) ? <svg aria-hidden="true" viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round"
    dangerouslySetInnerHTML={{ __html: appIconShapes[icon] }} /> : null;
}
const AppArtwork = createContext<ReadonlyMap<string, string>>(new Map());

export function AppArtworkProvider({ projectId, apps, children }: { projectId: string; apps: readonly AppDefinition[]; children: ReactNode }) {
  const urls = useMemo(() => {
    const result = new Map<string, string>();
    for (const { key, iconRevision } of apps) {
      if (iconRevision) result.set(key, `/api/apps/icon?${new URLSearchParams({ projectId, key, v: iconRevision })}`);
    }
    return result;
  }, [projectId, apps]);
  return <AppArtwork.Provider value={urls}>{children}</AppArtwork.Provider>;
}

export function AppIcon({ appKey }: { appKey?: string }) {
  const url = useContext(AppArtwork).get(appKey ?? "");
  const [failed, setFailed] = useState<string>();
  return <span className="app-icon" aria-hidden="true">
    {url && failed !== url
      ? <img key={url} src={url} alt="" width="128" height="128" draggable={false} onError={() => setFailed(url)} />
      : <AppIconGlyph icon="app"/>}
  </span>;
}
