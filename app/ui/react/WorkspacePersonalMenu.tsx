import { useUiText } from "../app/interface-messages";
import { useEffect, useMemo, useState } from "react";
import type { WorkspaceRegions } from "../../../resources/extension-runtime/workspace-theme";
import type { Session } from "../app/types";
import {
  changeRegion, decodePersonalLayout, emptyPersonalLayout, personalLayoutKey,
  type ScreenVariant, type WorkspacePersonalLayout,
} from "../app/workspace-personal-layout";

const defaults = emptyPersonalLayout();
const noSessions: readonly Session[] = [];
function load(key: string) {
  try { return decodePersonalLayout(localStorage.getItem(key)); }
  catch { return defaults; }
}

export function useWorkspacePersonalLayout(user: string | undefined, project: string | undefined) {
  const text = useUiText();
  const key = user && project ? personalLayoutKey(user, project) : "";
  const [entry, setEntry] = useState<{ key: string; value: WorkspacePersonalLayout; error: string }>();
  const initial = useMemo(() => key ? load(key) : defaults, [key]);
  useEffect(() => {
    if (!key) return;
    const read = (event: StorageEvent) => {
      if (event.key === key || event.key === null) setEntry({ key, value: load(key), error: "" });
    };
    window.addEventListener("storage", read);
    // The user could return to a project after another tab updated it.
    setEntry({ key, value: load(key), error: "" });
    return () => window.removeEventListener("storage", read);
  }, [key]);
  const update = (edit: (layout: WorkspacePersonalLayout) => WorkspacePersonalLayout) => {
    if (!key) return;
    const previous = load(key);
    try {
      const value = edit(previous);
      localStorage.setItem(key, JSON.stringify(value));
      setEntry({ key, value, error: "" });
    } catch (cause) {
      setEntry({ key, value: previous, error: cause instanceof Error ? cause.message : text("personalLayoutSaveFailed") });
    }
  };
  return { available: !!key, value: entry?.key === key ? entry.value : initial, error: entry?.key === key ? entry.error : "", update };
}

export function usePinnedWorkspaceSessions(pins: WorkspacePersonalLayout["pins"], owner: string, sessions: readonly Session[]) {
  return useMemo(() => {
    const eligible = pins.filter(pin => pin.owner === owner);
    if (!eligible.length) return noSessions;
    // Only show references found in the currently authorized directory.
    const authorized = new Map(sessions.map(session => [session.id, session]));
    return eligible.flatMap(pin => authorized.get(pin.session) ?? []);
  }, [pins, owner, sessions]);
}

export function WorkspacePersonalMenu({ model, variant, regions }: {
  model: ReturnType<typeof useWorkspacePersonalLayout>;
  variant: ScreenVariant;
  regions?: WorkspaceRegions;
}) {
  const text = useUiText();
  if (!model.available || (!regions?.top?.length && !regions?.bottom?.length)) return null;
  return <section className="settings-section workspace-personal-menu" aria-label={text("projectShortcutBars")}>
    <strong>{text("projectShortcutBars")}</strong>
    {(["top", "bottom"] as const).map((region) => regions?.[region] && <label key={region}>
      <input type="checkbox" checked={!model.value.hidden[variant].includes(region)}
        onChange={event => model.update(value => changeRegion(value, variant, region, event.target.checked))} />
      {text(region === "top" ? "showTopShortcuts" : "showBottomShortcuts")}
    </label>)}
    {model.error && <p role="alert">{model.error}</p>}
  </section>;
}
