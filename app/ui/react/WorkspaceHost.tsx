import { currentInterfaceText, useUiText, type InterfaceMessage } from "../app/interface-messages";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import type { WorkspaceBoot, WorkspaceBootAttempt, WorkspacePreset, WorkspaceThemeLibraryEntry } from "../../shared/workspace-presentation";
import { workspaceThemeZipLimit, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import { readAuthStatus, type AuthStatus } from "../app/auth-status";
import { downloadBlob } from "../app/workspace-downloads";
import {
  WorkspaceThemeSettingsContext, workspaceThemeChoiceKey, workspaceThemeOf, type WorkspaceThemeChoice, type WorkspaceThemeSettingsState,
} from "./workspace-theme-settings-context";
import {
  announceWorkspaceRevision, installWorkspaceTheme, readWorkspaceDevice, readWorkspaceThemeResource, workspacePresentation, WorkspacePresentationError,
  workspaceRevisionKey, workspaceThemeData, type WorkspaceThemeDataTransport,
} from "../app/workspace-presentation";
import { BootScreen } from "./BootScreen";
import "./workspace-host.css";
import { useManagedBrand } from "./managed-brand";
import { ManagedBrandContext } from "./BrandMark";

const WorkspaceRoot = lazy(() => import("./ReactWorkspaceRoot").then(module => ({ default: module.ReactWorkspaceRoot })));
const bundledThemeAssets = import.meta.glob<string>("../../../resources/workspace-themes/*/assets/**/*.png", {
  eager: true, import: "default", query: "?url&no-inline",
});
// Vite's dev server serves a CSS module at the plain URL. Read theme
// declarations as data in both dev and production, never as browser CSS.
const bundledThemeStyles = import.meta.glob<string>("../../../resources/workspace-themes/*/styles/*.css", {
  eager: true, import: "default", query: "?raw",
});
const standard: WorkspaceThemeChoice = { preset: "standard" };
const choiceOf = (selection: WorkspaceBoot | undefined): WorkspaceThemeChoice => selection?.kind === "saved" ? selection : standard;
type PreferenceDraft = { base: WorkspaceBoot; preferences: WorkspaceThemePreferences };
const loading = <BootScreen />;
type Props = { status: AuthStatus; expireSession: (status: AuthStatus) => void };

export function WorkspaceHost({ status, expireSession }: Props) {
  const brand=useManagedBrand(status);
  const text = useUiText();
  const [device] = useState(readWorkspaceDevice);
  const [selection, setSelection] = useState<WorkspaceBoot>();
  const [available, setAvailable] = useState(Boolean(device));
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<PreferenceDraft>();
  const [notice, setNotice] = useState<string | { key: InterfaceMessage }>("");
  const [library, setLibrary] = useState<WorkspaceThemeLibraryEntry[]>([]);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryNotice, setLibraryNotice] = useState("");
  const libraryInFlight = useRef(false);
  const savingRef = useRef<"theme" | "preferences" | undefined>(undefined);
  const pendingPreferences = useRef<PreferenceDraft | undefined>(undefined);
  const current = useRef<WorkspaceBoot | undefined>(undefined);
  const finishing = useRef<string | undefined>(undefined);
  const rejected = useRef<string | undefined>(undefined);
  const readSequence = useRef(0);
  const visibleDraft = draft?.base === selection ? draft : undefined;
  const editingPreferences = visibleDraft !== undefined;
  const show = useCallback((next: WorkspaceBoot) => {
    current.current = next;
    setSelection(next);
    if (next.kind === "default" && next.recovered) setNotice({ key: "themeRecoveredDefault" });
  }, []);
  const boot = useCallback(async () => {
    const request = ++readSequence.current;
    if (!device) return show({ kind: "default", revision: null });
    try {
      const next = await workspacePresentation<WorkspaceBoot>(status, device, { action: "boot" });
      if (request !== readSequence.current) return;
      show(next);
      if (next.kind === "default" && next.recovered && next.revision) announceWorkspaceRevision(status, next.revision);
    } catch (error) {
      if (request !== readSequence.current) return;
      if (error instanceof WorkspacePresentationError && [401, 409].includes(error.status)) {
        const auth = await readAuthStatus().catch(() => undefined);
        if (request !== readSequence.current) return;
        if (auth && !auth.authenticated) return expireSession(auth);
      }
      setAvailable(false);
      setNotice({ key: "themeUnreadableDefault" });
      show({ kind: "default", revision: null });
    }
  }, [device, expireSession, show, status]);

  useEffect(() => {
    void boot();
    const change = (event: StorageEvent) => {
      if (event.key !== workspaceRevisionKey || !event.newValue) return;
      try {
        const [user, revision] = JSON.parse(event.newValue);
        if (user === status.user?.userId && revision !== current.current?.revision) void boot();
      } catch { /* Ignore unrelated storage messages. */ }
    };
    window.addEventListener("storage", change);
    return () => { readSequence.current++; window.removeEventListener("storage", change); };
  }, [boot, status.user?.userId]);

  const fallback = useCallback(async (active: WorkspaceBootAttempt) => {
    if (!device || current.current !== active || rejected.current === active.revision) return;
    rejected.current = active.revision;
    // Restore the built-in presentation immediately, even if the network is unavailable.
    show({ kind: "default", revision: active.revision, recovered: true });
    try {
      const result = await workspacePresentation<{ fallback?: WorkspaceBoot }>(status, device, { action: "reject", revision: active.revision });
      if (current.current?.revision !== active.revision) return;
      if (!result.fallback) return void boot();
      show(result.fallback);
      if (result.fallback.revision) announceWorkspaceRevision(status, result.fallback.revision);
    } catch {
      if (current.current?.revision === active.revision) setAvailable(false);
    }
  }, [boot, device, show, status]);

  const presented = useCallback(() => {
    if (!device || editingPreferences || selection?.kind !== "saved" || current.current !== selection || finishing.current === selection.token) return;
    finishing.current = selection.token;
    void workspacePresentation<{ fallback?: WorkspaceBoot }>(status, device, {
      action: "finish", revision: selection.revision, token: selection.token, ready: true,
    }).then(({ fallback: reset }) => {
      if (current.current !== selection || !reset) return;
      show(reset);
      if (reset.revision) announceWorkspaceRevision(status, reset.revision);
    }).catch(() => { /* The interface is visible. A later boot may acknowledge it. */ });
  }, [device, editingPreferences, selection, show, status]);
  const choice = choiceOf(selection);
  const themeKey = choice.installed?.key;
  const preset = choice.preset;
  const loadChoiceResource = useCallback((preset: WorkspacePreset, themeKey: string | undefined, path: string, signal: AbortSignal) => {
    if (themeKey && device) return readWorkspaceThemeResource(status, device, themeKey, path, signal);
    if (themeKey) return Promise.reject(new Error(currentInterfaceText()("themeAssetUnavailable")));
    const key = `../../../resources/workspace-themes/${preset}/${path}`;
    const style = bundledThemeStyles[key];
    if (style !== undefined) return Promise.resolve(new Blob([style]));
    const url = bundledThemeAssets[key];
    if (!url) return Promise.reject(new WorkspacePresentationError(404, currentInterfaceText()("themeAssetUnavailable")));
    return fetch(url, { signal }).then(response => {
      if (!response.ok) throw new WorkspacePresentationError(response.status, currentInterfaceText()("themeAssetUnavailable"));
      return response.blob();
    });
  }, [device, status]);
  const loadResource = useCallback((path: string, signal: AbortSignal) =>
    loadChoiceResource(preset, themeKey, path, signal), [loadChoiceResource, preset, themeKey]);
  const themeData = useCallback<WorkspaceThemeDataTransport>((projectId, signal, change) =>
    device ? workspaceThemeData(status, device, themeKey ?? preset, projectId, signal, change)
      : Promise.reject(new Error(currentInterfaceText()("themeDataUnavailable"))), [device, status, themeKey, preset]);
  const readLibrary = useCallback(async () => {
    if (device) {
      const { themes } = await workspacePresentation<{ themes: WorkspaceThemeLibraryEntry[] }>(status, device, { action: "list" });
      setLibrary(themes);
      const selected = choiceOf(current.current).installed?.key;
      if (selected && !themes.some(entry => entry.key === selected)) {
        await boot();
        const revision = current.current?.revision;
        if (revision) announceWorkspaceRevision(status, revision);
      }
    }
  }, [boot, device, status]);
  const refreshLibrary = useCallback(async () => {
    if (!device || libraryInFlight.current) return;
    libraryInFlight.current = true;
    setLibraryBusy(true);
    setLibraryNotice("");
    try { await readLibrary(); }
    catch (error) { setLibraryNotice(error instanceof Error ? error.message : text("themeLibraryLoadFailed")); }
    finally { libraryInFlight.current = false; setLibraryBusy(false); }
  }, [device, readLibrary]);
  const changeLibrary: NonNullable<WorkspaceThemeSettingsState["library"]>["change"] = async action => {
    if (!device || !available || libraryInFlight.current) return;
    libraryInFlight.current = true;
    setLibraryBusy(true);
    setLibraryNotice("");
    try {
      if ("file" in action) {
        if (action.file.size > workspaceThemeZipLimit) throw new Error(text("themeZipTooLarge"));
        let replaced = false;
        try { await installWorkspaceTheme(status, device, action.file); }
        catch (error) {
          if (!(error instanceof WorkspacePresentationError) || error.status !== 409 || !error.replaceThemeKey) throw error;
          if (!window.confirm(error.message)) return;
          await installWorkspaceTheme(status, device, action.file, error.replaceThemeKey);
          replaced = true;
        }
        await readLibrary();
        setLibraryNotice(replaced ? text("themeUpdatedLayoutKept") : text("themePackageInstalled"));
      } else if ("download" in action) {
        const { key, theme } = action.download;
        downloadBlob(await readWorkspaceThemeResource(status, device, key), `${theme.id}.zip`);
      } else {
        await workspacePresentation(status, device, { action: "remove", themeKey: action.themeKey });
        await readLibrary();
        setLibraryNotice(text("themeRemoved"));
      }
    } catch (error) { setLibraryNotice(error instanceof Error ? error.message : text("themeLibraryUpdateFailed")); }
    finally { libraryInFlight.current = false; setLibraryBusy(false); }
  };
  const canEdit = (active: WorkspaceBoot) =>
    !(active.kind === "default" && active.recovered && rejected.current === active.revision);
  const save = async (active: WorkspaceBoot, candidate: WorkspaceThemeChoice, preferences?: WorkspaceThemePreferences) => {
    if (!device) return;
    const next = await workspacePresentation<WorkspaceBoot>(status, device, {
      action: "activate", revision: active.revision, preset: candidate.preset, themeKey: candidate.installed?.key, preferences,
    });
    if (current.current !== active) { void boot(); return; }
    readSequence.current++;
    show(next);
    if (next.revision) announceWorkspaceRevision(status, next.revision);
    return next;
  };
  const saveFailed = (error: unknown) => {
    if (error instanceof WorkspacePresentationError && error.status === 409) void boot();
    setNotice(error instanceof Error ? error.message : { key: "themeSaveFailed" });
  };
  const beginSave = (kind: NonNullable<typeof savingRef.current>) => {
    savingRef.current = kind;
    setSaving(true);
    setNotice("");
  };
  const endSave = () => {
    savingRef.current = undefined;
    setSaving(false);
  };
  const apply: WorkspaceThemeSettingsState["apply"] = async candidate => {
    const active = current.current;
    if (!device || !available || !active || !canEdit(active) || savingRef.current) return;
    beginSave("theme");
    try {
      await save(active, candidate);
    } catch (error) { saveFailed(error); }
    finally { endSave(); }
  };
  const updateDraft = (next: PreferenceDraft | undefined) => {
    pendingPreferences.current = next;
    setDraft(next);
  };
  const customize: WorkspaceThemeSettingsState["customize"] = change => {
    const active = current.current;
    if (!device || !available || !active || !canEdit(active) || savingRef.current === "theme" ||
      workspaceThemeChoiceKey(choiceOf(active)) !== workspaceThemeChoiceKey(choice)) return;
    const pending = pendingPreferences.current;
    if (pending && pending.base !== active) return;
    const preferences = pending?.preferences ?? (active.kind === "saved" ? active.preferences : undefined) ?? {};
    updateDraft({ base: active, preferences: change(preferences) });
    if (savingRef.current) return;

    // Paint the draft immediately; keep only the newest unsaved changes behind one write.
    beginSave("preferences");
    void (async () => {
      try {
        let requested = pendingPreferences.current;
        while (requested && requested.base === current.current) {
          const next = await save(requested.base, choice, requested.preferences);
          const queued = pendingPreferences.current;
          if (!next || !queued || queued === requested) break;
          requested = { base: next, preferences: queued.preferences };
          updateDraft(requested);
        }
      } catch (error) { saveFailed(error); }
      finally {
        updateDraft(undefined);
        endSave();
      }
    })();
  };
  const canEditSelection = available && !!selection && canEdit(selection);
  const themeSettings: WorkspaceThemeSettingsState = {
    current: choice,
    preferences: visibleDraft?.preferences ?? (selection?.kind === "saved" ? selection.preferences : undefined),
    canChange: canEditSelection && !saving,
    canCustomize: canEditSelection && (!saving || editingPreferences),
    notice: typeof notice === "string" ? notice : text(notice.key),
    apply,
    customize,
    loadPreview: loadChoiceResource,
    library: available ? { themes: library, busy: libraryBusy, notice: libraryNotice, refresh: refreshLibrary, change: changeLibrary } : undefined,
  };
  return selection ? <ManagedBrandContext.Provider value={brand}><WorkspaceThemeSettingsContext.Provider value={themeSettings}>
      <Suspense fallback={loading}><WorkspaceRoot initialAuthStatus={status} onSessionExpired={expireSession}
        preset={choice.preset} theme={workspaceThemeOf(choice)} preferences={themeSettings.preferences} loadResource={loadResource}
        themeData={available && device ? themeData : undefined}
        onResourceError={selection.kind === "saved" && !editingPreferences ? kind => {
          if (current.current !== selection) return;
          if (kind !== "worker") return void fallback(selection);
          show({ kind: "default", revision: selection.revision });
          setNotice({ key: "themeTemporarilyUnavailable" });
        } : undefined}
        onPresented={presented} />
      </Suspense>
    </WorkspaceThemeSettingsContext.Provider></ManagedBrandContext.Provider> : loading;
}
