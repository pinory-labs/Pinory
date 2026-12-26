import { currentInterfaceText, useUiText, type InterfaceMessage } from "../app/interface-messages";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExecutionMode } from "../../shared/execution-mode";
import type { WorkspaceBoot, WorkspaceBootAttempt, WorkspacePreset, WorkspaceThemeLibraryEntry } from "../../shared/workspace-presentation";
import { workspaceThemeZipLimit, type WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import { readAuthStatus, type AuthStatus } from "../app/auth-status";
import { retryRead } from "../app/read-retry";
import { downloadBlob } from "../app/workspace-downloads";
import {
  WorkspaceThemeSettingsContext, themeChoiceNeedsProjectScope, workspaceThemeChoiceKey, workspaceThemeOf, type WorkspaceThemeChoice, type WorkspaceThemeSettingsState,
} from "./workspace-theme-settings-context";
import {
  announceWorkspaceRevision, installWorkspaceTheme, readWorkspaceDevice, readWorkspaceThemeResource, workspacePresentation, WorkspacePresentationError,
  workspaceRevisionKey, workspaceThemeData, type WorkspaceThemeDataTransport,
} from "../app/workspace-presentation";
import { ReactWorkspaceRoot } from "./ReactWorkspaceRoot";
import "./workspace-host.css";
import { useManagedBrand } from "./managed-brand";
import { ManagedBrandContext } from "./BrandMark";
import { InitialThemeAssets } from "./initial-theme-assets";

const bundledThemeTemplates = import.meta.glob<string>("../../../resources/themes/*/index.html", {
  eager: true, import: "default", query: "?raw",
});
const bundledThemeAssets = import.meta.glob<string>([
  "../../../resources/themes/*/**/*.{js,mjs,css}",
  "../../../resources/themes/*/assets/**/*.png",
  "!../../../resources/themes/*/src/**",
], {
  eager: true, import: "default", query: "?url&no-inline",
});
const standard: WorkspaceThemeChoice = { preset: "standard" };
const choiceOf = (selection: WorkspaceBoot | undefined): WorkspaceThemeChoice => selection?.kind === "saved" ? selection : standard;
type PreferenceDraft = { base: WorkspaceBoot; preferences: WorkspaceThemePreferences };
type ScopePreview = { base: WorkspaceBoot; target: WorkspaceBoot; choice?: WorkspaceThemeChoice; preferences?: WorkspaceThemePreferences };
type DisplayedWorkspace = WorkspaceBoot & { provisional?: true };
type Props = { status: AuthStatus; expireSession: (status: AuthStatus) => void };

function readThemeResource(status: AuthStatus, device: string | undefined, projectId: string | undefined,
  preset: WorkspacePreset, themeKey: string | undefined, path: string, signal: AbortSignal) {
  if (themeKey && device) return readWorkspaceThemeResource(status, device, projectId, themeKey, path, signal);
  if (themeKey) return Promise.reject(new Error(currentInterfaceText()("themeAssetUnavailable")));
  const key = `../../../resources/themes/${preset}/${path}`;
  const template = bundledThemeTemplates[key];
  if (template !== undefined) return Promise.resolve(new Blob([template]));
  const url = bundledThemeAssets[key];
  if (!url) return Promise.reject(new WorkspacePresentationError(404, currentInterfaceText()("themeAssetUnavailable")));
  // Unlike a failed module import, asset reads can be retried after a disconnect.
  return retryRead(async () => {
    const response = await fetch(url, { signal, headers: path.endsWith(".css") ? { Accept: "text/css" } : undefined });
    if (!response.ok) throw new WorkspacePresentationError(response.status, currentInterfaceText()("themeAssetUnavailable"));
    return response.blob();
  }, signal);
}

export function WorkspaceHost({ status, expireSession }: Props) {
  const brand=useManagedBrand(status);
  const text = useUiText();
  const [device] = useState(readWorkspaceDevice);
  const [projectId, setProjectId] = useState<string | undefined>(undefined);
  const [executionMode, setExecutionMode] = useState<ExecutionMode>();
  const initialPresentation = useRef<{ projectId: string; selection: WorkspaceBoot | null }>(undefined);
  const initialAssets = useRef<{ projectId: string; selection: WorkspaceBoot | null; assets: InitialThemeAssets }>(undefined);
  const receivePresentation = useCallback((projectId: string, selection: WorkspaceBoot | null) => {
    initialPresentation.current = { projectId, selection };
    initialAssets.current?.assets.dispose();
    // The incoming scope has been authorized in bootstrap. Start the actual
    // render assets before publishing the project to background consumers.
    const choice = choiceOf(selection ?? undefined);
    initialAssets.current = { projectId, selection, assets: new InitialThemeAssets(workspaceThemeOf(choice).frontend,
      (path, signal) => readThemeResource(status, device, projectId, choice.preset, choice.installed?.key, path, signal)) };
  }, [status, device]);
  useEffect(() => () => initialAssets.current?.assets.dispose(), []);
  const projectRef = useRef<string | undefined>(undefined);
  const onActiveProjectChange = useCallback((next: string, mode: ExecutionMode) => {
    if (initialAssets.current && initialAssets.current.projectId !== next) {
      initialAssets.current.assets.dispose();
      initialAssets.current = undefined;
    }
    projectRef.current = next;
    setProjectId(next);
    setExecutionMode(mode);
  }, []);
  const [selection, setSelection] = useState<DisplayedWorkspace>();
  const selectionProject = useRef<string | undefined>(undefined);
  const [available, setAvailable] = useState(Boolean(device));
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<PreferenceDraft>();
  const [preview, setPreview] = useState<ScopePreview>();
  const reviewing = useRef(false);
  const [notice, setNotice] = useState<string | { key: InterfaceMessage }>("");
  const [library, setLibrary] = useState<WorkspaceThemeLibraryEntry[]>([]);
  const [libraryActivity, setLibraryActivity] = useState<"reading" | "changing">();
  const libraryBusy = !!libraryActivity;
  const [libraryNotice, setLibraryNotice] = useState("");
  const libraryInFlight = useRef<string | undefined>(undefined);
  const libraryMutationInFlight = useRef<string | undefined>(undefined);
  const savingRef = useRef<"theme" | "preferences" | undefined>(undefined);
  const pendingPreferences = useRef<PreferenceDraft | undefined>(undefined);
  const current = useRef<WorkspaceBoot | undefined>(undefined);
  const finishing = useRef<string | undefined>(undefined);
  const presentationWaiters = useRef(new Map<WorkspaceBootAttempt, () => void>());
  const rejected = useRef<string | undefined>(undefined);
  const readSequence = useRef(0);
  const visibleDraft = draft?.base === selection ? draft : undefined;
  const editingPreferences = visibleDraft !== undefined;
  const show = useCallback((next: DisplayedWorkspace) => {
    if (projectId !== projectRef.current) return;
    selectionProject.current = projectId;
    current.current = next;
    setSelection(next);
    if (next.kind === "default" && next.recovered) setNotice({ key: "themeRecoveredDefault" });
    else if (next.migrationNotice) setNotice({ key: next.migrationNotice === "ownership"
      ? "themeMigrationOwnership" : "themeMigrationConflict" });
  }, [projectId]);
  const boot = useCallback(async () => {
    const request = ++readSequence.current;
    if (projectId === undefined) return;
    if (!device || !projectId) return show({ kind: "default", revision: null });
    try {
      const next = await workspacePresentation<WorkspaceBoot>(status, device, projectId, { action: "boot" });
      if (request !== readSequence.current || projectId !== projectRef.current) return;
      setAvailable(true);
      setNotice(previous => typeof previous !== "string" && previous.key === "themeUnreadableDefault" ? "" : previous);
      show(next);
      if (next.kind === "default" && next.recovered && next.revision) announceWorkspaceRevision(status, next.revision);
    } catch (error) {
      if (request !== readSequence.current || projectId !== projectRef.current) return;
      if (error instanceof WorkspacePresentationError && [401, 409].includes(error.status)) {
        const auth = await readAuthStatus().catch(() => undefined);
        if (request !== readSequence.current || projectId !== projectRef.current) return;
        if (auth && !auth.authenticated) return expireSession(auth);
      }
      setAvailable(false);
      setNotice({ key: "themeUnreadableDefault" });
      if (selectionProject.current !== projectId) show({ kind: "default", revision: null });
    }
  }, [device, expireSession, projectId, show, status]);

  useEffect(() => {
    setLibrary([]);
    setLibraryActivity(undefined);
    setLibraryNotice("");
    setNotice("");
    setPreview(undefined);
    reviewing.current = false;
    pendingPreferences.current = undefined;
    setDraft(undefined);
    setAvailable(Boolean(device && projectId));
    const initial = initialPresentation.current;
    if (initial && initial.projectId === projectId) {
      initialPresentation.current = undefined;
      if (initial.selection) {
        show(initial.selection);
        if (initial.selection.kind === "default" && initial.selection.recovered && initial.selection.revision)
          announceWorkspaceRevision(status, initial.selection.revision);
      } else {
        setAvailable(false);
        setNotice({ key: "themeUnreadableDefault" });
        if (selectionProject.current !== projectId) show({ kind: "default", revision: null });
      }
    } else void boot();
    const change = (event: StorageEvent) => {
      if (event.key !== workspaceRevisionKey || !event.newValue) return;
      try {
        const [user, revision, project, global, themeKey] = JSON.parse(event.newValue);
        if (user !== status.user?.userId || revision === current.current?.revision) return;
        if (themeKey && themeKey !== choiceOf(current.current).installed?.key &&
          !(current.current?.kind === "default" && current.current.recovered)) return;
        if (project && project !== projectId && !(global && (themeKey || current.current?.scope === "global"))) return;
        if (!reviewing.current && !savingRef.current) void boot();
      } catch { /* Ignore unrelated storage messages. */ }
    };
    window.addEventListener("storage", change);
    const refresh = () => {
      if (!reviewing.current && !savingRef.current && document.visibilityState === "visible") void boot();
    };
    window.addEventListener("online", refresh);
    const cleared = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.projectId !== projectId || detail.themeId !== workspaceThemeOf(choiceOf(current.current)).id) return;
      reviewing.current = false;
      setPreview(undefined);
      void boot();
    };
    window.addEventListener("pinory:theme-data-cleared", cleared);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      readSequence.current++;
      for (const resolve of presentationWaiters.current.values()) resolve();
      window.removeEventListener("storage", change);
      window.removeEventListener("online", refresh);
      window.removeEventListener("pinory:theme-data-cleared", cleared);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [boot, device, projectId, executionMode, show, status]);

  const fallback = useCallback(async (active: WorkspaceBootAttempt) => {
    if (!device || !projectId || selectionProject.current !== projectId ||
      current.current !== active) return;
    if (active.scope === "global" || rejected.current === active.revision) {
      show({ kind: "default", recovered: true, provisional: true, revision: active.revision, globalRevision: active.globalRevision,
        scope: active.scope, canChooseScope: active.canChooseScope, canManageGlobalThemes: active.canManageGlobalThemes });
      setNotice({ key: "themeTemporarilyUnavailable" });
      presentationWaiters.current.get(active)?.();
      return;
    }
    rejected.current = active.revision;
    presentationWaiters.current.get(active)?.();
    // Restore the built-in presentation immediately, even if the network is unavailable.
    show({ kind: "default", revision: active.revision, recovered: true, provisional: true });
    try {
      const result = await workspacePresentation<{ fallback?: WorkspaceBoot }>(status, device, projectId,
        { action: "reject", revision: active.revision });
      if (projectId !== projectRef.current || current.current?.revision !== active.revision) return;
      if (!result.fallback) return void boot();
      show(result.fallback);
      announceWorkspaceRevision(status, result.fallback.revision ?? "", projectId);
    } catch {
      if (projectId === projectRef.current && current.current?.revision === active.revision) setAvailable(false);
    }
  }, [boot, device, projectId, show, status]);

  const waitForPresentation = useCallback((next: WorkspaceBoot) => {
    if (next.kind !== "saved") return Promise.resolve();
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        presentationWaiters.current.delete(next);
        resolve();
      };
      const timer = setTimeout(done, 12_000);
      presentationWaiters.current.set(next, done);
    });
  }, []);

  const showAndWait = useCallback(async (next: WorkspaceBoot) => {
    const ready = waitForPresentation(next);
    show(next);
    await ready;
    return next;
  }, [show, waitForPresentation]);

  const presented = useCallback(() => {
    if (!device || !projectId || selectionProject.current !== projectId ||
      selection?.kind !== "saved" || current.current !== selection) return;
    if (!selection.token) {
      presentationWaiters.current.get(selection)?.();
      return;
    }
    if (finishing.current === selection.token) return;
    finishing.current = selection.token;
    void workspacePresentation<{ fallback?: WorkspaceBoot }>(status, device, projectId, {
      action: "finish", revision: selection.revision, token: selection.token, ready: true,
    }).then(({ fallback: reset }) => {
      if (current.current !== selection || !reset) return;
      show(reset);
      if (reset.revision) announceWorkspaceRevision(status, reset.revision);
    }).catch(() => {
      if (finishing.current === selection.token) finishing.current = undefined;
      if (current.current === selection) setNotice({ key: "themeSaveFailed" });
    }).finally(() => presentationWaiters.current.get(selection)?.());
  }, [device, editingPreferences, projectId, selection, show, status]);
  const scopedSelection = selectionProject.current === projectId ? selection : undefined;
  const choice = choiceOf(scopedSelection);
  const themeKey = choice.installed?.key;
  const installation = choice.installed?.installation;
  const version = choice.installed?.version;
  const preset = choice.preset;
  const loadChoiceResource = useCallback((preset: WorkspacePreset, themeKey: string | undefined, path: string, signal: AbortSignal) =>
    readThemeResource(status, device, projectId, preset, themeKey, path, signal), [device, projectId, status]);
  const loadResource = useCallback((path: string, signal: AbortSignal) => {
    const prepared = initialAssets.current;
    const initial = prepared && choiceOf(prepared.selection ?? undefined);
    if (prepared && prepared.projectId === projectId && initial?.preset === preset && initial.installed?.key === themeKey &&
      initial.installed?.installation === installation && initial.installed?.version === version) {
      const asset = prepared.assets.take(path, signal);
      if (asset) return asset;
    }
    return loadChoiceResource(preset, themeKey, path, signal);
  }, [loadChoiceResource, projectId, preset, themeKey, installation, version]);
  const themeData = useCallback<WorkspaceThemeDataTransport>((projectId, signal, change) =>
    device ? workspaceThemeData(status, device, themeKey ?? preset, projectId, signal, change)
      : Promise.reject(new Error(currentInterfaceText()("themeDataUnavailable"))), [device, status, themeKey, preset, installation, version]);
  const readLibrary = useCallback(async () => {
    if (device && projectId) {
      const { themes } = await workspacePresentation<{ themes: WorkspaceThemeLibraryEntry[] }>(status, device, projectId, { action: "list" });
      if (projectRef.current !== projectId) return;
      setLibrary(themes);
      const selected = choiceOf(current.current).installed;
      const listed = selected && themes.find(entry => entry.key === selected.key);
      if (selected && (!listed?.theme || listed.installation !== selected.installation || listed.version !== selected.version) &&
          !reviewing.current && !savingRef.current) await boot();
    }
  }, [boot, device, projectId, status]);
  const refreshLibrary = useCallback(async () => {
    if (!device || !projectId || libraryInFlight.current === projectId || libraryMutationInFlight.current === projectId) return;
    libraryInFlight.current = projectId;
    setLibraryActivity("reading");
    setLibraryNotice("");
    try { await readLibrary(); }
    catch (error) { if (projectRef.current === projectId) setLibraryNotice(error instanceof Error ? error.message : text("themeLibraryLoadFailed")); }
    finally {
      if (libraryInFlight.current === projectId) {
        libraryInFlight.current = undefined;
        if (projectRef.current === projectId) setLibraryActivity(undefined);
      }
    }
  }, [device, projectId, readLibrary]);
  const changeLibrary: NonNullable<WorkspaceThemeSettingsState["library"]>["change"] = async action => {
    if (!device || !projectId || !available || libraryMutationInFlight.current || libraryInFlight.current === projectId ||
        reviewing.current || savingRef.current) return;
    libraryMutationInFlight.current = projectId;
    setLibraryActivity("changing");
    setLibraryNotice("");
    try {
      if ("file" in action) {
        if (action.file.size > workspaceThemeZipLimit) throw new Error(text("themeZipTooLarge"));
        const layer = action.layer ?? "project";
        let installed: string;
        let replaced = false;
        try {
          ({ installed } = await installWorkspaceTheme(status, device, projectId, action.file, undefined, layer));
        }
        catch (error) {
          if (!(error instanceof WorkspacePresentationError) || error.status !== 409 || !error.replaceThemeKey) throw error;
          if (!window.confirm(error.message)) return;
          ({ installed } = await installWorkspaceTheme(status, device, projectId, action.file, error.replaceThemeKey, layer));
          replaced = true;
        }
        announceWorkspaceRevision(status, String(Date.now()), projectId, layer === "global", installed);
        if (projectId !== projectRef.current) return;
        const recover = current.current?.kind === "default" && current.current.recovered;
        await Promise.all([readLibrary(), recover && boot()]);
        if (projectId === projectRef.current)
          setLibraryNotice(replaced ? text("themeUpdatedLayoutKept") : text(layer === "global" ? "themePackageInstalledGlobal" : "themePackageInstalled"));
      } else if ("download" in action) {
        const { key, theme } = action.download;
        downloadBlob(await readWorkspaceThemeResource(status, device, projectId, key), `${theme.id}.zip`);
      } else {
        await workspacePresentation(status, device, projectId, { action: "remove", themeKey: action.themeKey });
        await readLibrary();
        if (projectId === projectRef.current) setLibraryNotice(text("themeRemoved"));
      }
    } catch (error) { if (projectId === projectRef.current) setLibraryNotice(error instanceof Error ? error.message : text("themeLibraryUpdateFailed")); }
    finally {
      libraryMutationInFlight.current = undefined;
      if (projectId === projectRef.current) setLibraryActivity(undefined);
    }
  };
  const canEdit = (active: WorkspaceBoot) =>
    !(active.kind === "default" && active.recovered && rejected.current === active.revision);
  const pending = preview?.base === scopedSelection ? preview : undefined;
  const editing = pending?.target ?? scopedSelection;
  const save = async (active: WorkspaceBoot, candidate: WorkspaceThemeChoice, preferences?: WorkspaceThemePreferences, target = active) => {
    if (!device || !projectId || selectionProject.current !== projectId || !target.scope) return;
    const next = await workspacePresentation<WorkspaceBoot>(status, device, projectId, {
      action: "activate", revision: active.revision, preset: candidate.preset,
      themeKey: candidate.installed?.key, preferences,
      scope: target.scope, globalRevision: target.globalRevision,
    });
    if (projectId !== projectRef.current) return;
    if (current.current !== active) { void boot(); return; }
    readSequence.current++;
    await showAndWait(next);
    if (next.revision) announceWorkspaceRevision(status, next.revision, projectId, next.scope === "global");
    return next;
  };
  const saveFailed = (error: unknown) => {
    if (projectId !== projectRef.current) return;
    if (error instanceof WorkspacePresentationError && error.status === 409 && !reviewing.current) void boot();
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
  const canEditSelection = available && !!editing?.scope && canEdit(editing);
  const needsProjectScope = (candidate: WorkspaceThemeChoice) => themeChoiceNeedsProjectScope(editing?.scope, candidate);
  const canChange: WorkspaceThemeSettingsState["canChange"] = candidate => {
    if (!editing || !available || saving || libraryBusy || !canEdit(editing)) return false;
    if (needsProjectScope(candidate))
      return editing.canChooseScope === true && !pending;
    return canEditSelection;
  };
  const apply: WorkspaceThemeSettingsState["apply"] = async candidate => {
    const active = current.current;
    if (!device || !projectId || selectionProject.current !== projectId || !active ||
      !canChange(candidate) || savingRef.current) return;
    if (needsProjectScope(candidate))
      return changeScope("project", candidate);
    if (pending) {
      setPreview({ ...pending, choice: candidate, preferences: undefined });
      return;
    }
    beginSave("theme");
    try {
      await save(active, candidate);
    } catch (error) { saveFailed(error); }
    finally { endSave(); }
  };
  const closeScopePreview = () => {
    reviewing.current = false;
    setPreview(undefined);
  };
  const cancelScope = () => {
    closeScopePreview();
    setNotice("");
  };
  const changeScope = async (nextScope: WorkspaceThemeSettingsState["scope"], candidate?: WorkspaceThemeChoice) => {
    const active = current.current;
    if (!device || !projectId || selectionProject.current !== projectId || !available ||
      !active || !active.canChooseScope || savingRef.current) return;
    if (nextScope === editing?.scope) return;
    if (nextScope === active.scope) return cancelScope();
    beginSave("theme");
    try {
      const target = await workspacePresentation<WorkspaceBoot>(status, device, projectId, { action: "preview", scope: nextScope });
      if (current.current !== active || projectId !== projectRef.current) return;
      if (nextScope === "project" && target.revision !== active.revision) return void boot();
      readSequence.current++;
      reviewing.current = true;
      setPreview({ base: active, target, choice: candidate });
    } catch (error) { saveFailed(error); }
    finally { endSave(); }
  };
  const saveScope = async () => {
    if (!pending || !device || !projectId || projectId !== projectRef.current || savingRef.current) return;
    const { base, target, choice, preferences } = pending;
    if (!target.scope || current.current !== base) return;
    if (target.scope === "global" && !window.confirm(text("confirmFollowGlobalTheme"))) return;
    beginSave("theme");
    try {
      if (choice || preferences) {
        await save(base, choice ?? choiceOf(target), preferences, target);
      } else {
        const next = await workspacePresentation<WorkspaceBoot>(status, device, projectId,
          { action: "scope", scope: target.scope, revision: base.revision, globalRevision: target.globalRevision });
        if (projectRef.current !== projectId || current.current !== base) return;
        await showAndWait(next);
        announceWorkspaceRevision(status, next.revision ?? "", projectId);
      }
      if (projectId === projectRef.current) closeScopePreview();
    } catch (error) {
      if (projectId === projectRef.current && error instanceof WorkspacePresentationError && error.status === 409)
        closeScopePreview();
      saveFailed(error);
    }
    finally { endSave(); }
  };
  const updateDraft = (next: PreferenceDraft | undefined) => {
    pendingPreferences.current = next;
    setDraft(next);
  };
  const customize: WorkspaceThemeSettingsState["customize"] = change => {
    if (pending) {
      const base = pending.choice ? {} : pending.target.kind === "saved" ? pending.target.preferences ?? {} : {};
      setPreview({ ...pending, preferences: change(pending.preferences ?? base) });
      return;
    }
    const active = current.current;
    if (!device || !projectId || selectionProject.current !== projectId || !available ||
      !active || !canEdit(active) || savingRef.current === "theme" ||
      workspaceThemeChoiceKey(choiceOf(active)) !== workspaceThemeChoiceKey(choice)) return;
    const queuedDraft = pendingPreferences.current;
    const preferences = queuedDraft?.base === active ? queuedDraft.preferences
      : active.kind === "saved" ? active.preferences ?? {} : {};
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
  const livePreferences = visibleDraft?.preferences ?? (scopedSelection?.kind === "saved" ? scopedSelection.preferences : undefined);
  const themeSettings: WorkspaceThemeSettingsState = {
    current: pending?.choice ?? choiceOf(editing),
    scope: editing?.scope ?? "global",
    pendingScope: !!pending, saveScope, cancelScope,
    canChooseScope: !!scopedSelection?.canChooseScope,
    scopeBusy: saving || libraryBusy,
    changeScope,
    preferences: pending ? pending.preferences ?? (!pending.choice && editing?.kind === "saved" ? editing.preferences : undefined) : livePreferences,
    canChange,
    canCustomize: canEditSelection && libraryActivity !== "changing" && (!saving || editingPreferences),
    notice: typeof notice === "string" ? notice : text(notice.key),
    apply,
    customize,
    loadPreview: loadChoiceResource,
    library: available && projectId ? { themes: library, busy: libraryBusy || !!pending || saving, notice: libraryNotice,
      canManageGlobalThemes: scopedSelection?.canManageGlobalThemes ?? false, refresh: refreshLibrary, change: changeLibrary } : undefined,
  };
  return <ManagedBrandContext.Provider value={brand}><WorkspaceThemeSettingsContext.Provider value={themeSettings}>
      <ReactWorkspaceRoot initialAuthStatus={status} onSessionExpired={expireSession}
        device={device} onInitialPresentation={receivePresentation}
        preset={choice.preset} theme={workspaceThemeOf(choice)} preferences={livePreferences}
        presentationProject={scopedSelection ? projectId : undefined} loadResource={loadResource}
        themeData={available && device && scopedSelection && !scopedSelection.provisional ? themeData : undefined}
        onResourceError={scopedSelection?.kind === "saved" ? kind => {
          if (current.current !== scopedSelection) return;
          if (editingPreferences && kind === "wallpaper") return;
          if (kind !== "temporary") return void fallback(scopedSelection);
          presentationWaiters.current.get(scopedSelection)?.();
          show({ kind: "default", recovered: true, provisional: true, revision: scopedSelection.revision, globalRevision: scopedSelection.globalRevision,
            scope: scopedSelection.scope, canChooseScope: scopedSelection.canChooseScope, canManageGlobalThemes: scopedSelection.canManageGlobalThemes });
          setNotice({ key: "themeTemporarilyUnavailable" });
        } : undefined}
        onPresented={presented} onActiveProjectChange={onActiveProjectChange} />
    </WorkspaceThemeSettingsContext.Provider></ManagedBrandContext.Provider>;
}
