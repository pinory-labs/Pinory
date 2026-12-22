import { useUiText } from "../app/interface-messages";
import { useEffect, useMemo, useState } from "react";
import type { Session } from "../app/types";
import {
  changePin, decodePersonalLayout, emptyPersonalLayout, personalLayoutKey,
  type WorkspacePersonalLayout,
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
    if (!key) return false;
    const previous = load(key);
    try {
      const value = edit(previous);
      if (value===previous) return true;
      localStorage.setItem(key, JSON.stringify(value));
      setEntry({ key, value, error: "" });
      return true;
    } catch (cause) {
      setEntry({ key, value: previous, error: cause instanceof Error ? cause.message : text("personalLayoutSaveFailed") });
      return false;
    }
  };
  const pin=(owner:string,session:string,pinned:boolean,complete?:readonly Session[])=>update(value=>{
    if (!pinned && !value.pins.some(item=>item.owner===owner && item.session===session)) return value;
    // Filter stale pins only against a complete directory, never a search or a partial Bot page.
    if (complete && value.pins.some(item=>item.owner===owner && item.session!==session)) {
      const ids=new Set(complete.map(row=>row.id));
      value={...value,pins:value.pins.filter(item=>item.owner!==owner || ids.has(item.session))};
    }
    return changePin(value,{owner,session},pinned);
  });
  const forget=(owner:string)=>update(value=>value.pins.some(item=>item.owner===owner)
    ? {...value,pins:value.pins.filter(item=>item.owner!==owner)} : value);
  return { available: !!key, value: entry?.key === key ? entry.value : initial, error: entry?.key === key ? entry.error : "", update, pin, forget };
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
