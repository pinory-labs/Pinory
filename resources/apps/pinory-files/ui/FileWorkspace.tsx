import { language, text } from "./language";
import {
compareStructural,
observable,
observableRef,
reaction
} from "mobx";
import { Observer } from "mobx-react-lite";
import { Fragment,useImperativeHandle,type Ref } from "react";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import {
afterAppLayout,
appClasses,
useAppController,
} from "../../../extension-runtime/react-controller";
import { fileUrl,filesClient } from "./client";
import { parseSharedFileReference } from '../../../extension-runtime/file-references.mjs';
import {
createProjectEntry,
deleteProjectEntries,
fetchProjectDirectory,
fileListPageSize,
invalidateDirectoryCache,
moveProjectEntries,
moveProjectEntry,
normalizeProjectPath,
projectParentPath,
searchProjectDirectory,
uploadProjectFile,
} from "./file-api";
import ProjectDirectoryTree from "./ProjectDirectoryTree";
import type {
ProjectDirectoryPage,
ProjectFile,
ProjectSearchResult,
} from "./types";
type OperationKind = "new-file" | "new-folder" | "rename" | "move";
type FileOperation = {
  kind: OperationKind;
  name: string;
  destination: string;
  sourcePaths: string[];
  busy: boolean;
  error: string;
};
type Location = {
  originId?: string; originName?: string; protocol?:string;
  id: string;
  name: string;
  path: string;
  type: string;
  access: string;
};
type Props = {
  projectId: string;
  projectPath: string;
  refreshKey?: number;
  sourcesRevision?: number;
  initialPath?: string;
  initialType?: ProjectFile["type"];
  navigationKey?: number;
  defaultShowHidden?: boolean;
} & {
  onManageSources?: (path?: string) => void;
  onConnectServer?: () => void;
  onClose?: (...args: []) => void;
  onPreview?: (...args: [entry: ProjectFile]) => void;
  onOpen?: (...args: [entry: ProjectFile]) => void;
  onReference?: (...args: [entry: ProjectFile]) => void;
  onChanged?: (...args: []) => void;
  onDirty?: (...args: [value: boolean]) => void;
  onUploadStatus?: (...args: [message: string, failed: boolean]) => void;
  ref?: Ref<FileWorkspaceHandle>;
};
export default function FileWorkspace(input: Props) {
  const controller = useAppController(createFileWorkspaceController, {
    ...{
      refreshKey: 0,
      initialPath: "",
      initialType: "folder",
      navigationKey: 0,
      defaultShowHidden: false,
    },
    ...input,
  });
  useImperativeHandle(input.ref, () => controller?.api as FileWorkspaceHandle, [
    controller,
  ]);
  return controller && <Observer>{controller.render}</Observer>;
}
function createFileWorkspaceController(
  props: Props &
    Required<
      Pick<
        Props,
        | "refreshKey"
        | "initialPath"
        | "initialType"
        | "navigationKey"
        | "defaultShowHidden"
      >
    >,
) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      currentPath: ".",
      site: null as {path:string;entries:string[];entry:string}|null,
      showPathInput: false,
      pathInput: "",
      locations: [] as Location[],
      collapsedSources: new Set<string>(),
      recentPaths: [] as string[],
      operationRoot: ".",
      workspaceElement: undefined as HTMLElement | undefined,
      navigationElement: undefined as HTMLElement | undefined,
      navigationTrigger: undefined as HTMLButtonElement | undefined,
      breadcrumbsElement: undefined as HTMLElement | undefined,
      navigationOpen: false,
      compactNavigation: false,
      page: null as ProjectDirectoryPage | null,
      entries: [] as ProjectFile[],
      nextCursor: undefined as string | undefined,
      selectedPath: "",
      selectedPaths: new Set<string>(),
      selectionAnchorPath: "",
      loading: true,
      searching: false,
      uploading: false,
      error: "",
      status: "",
      showHidden: props.defaultShowHidden,
      searchQuery: "",
      searchResult: null as ProjectSearchResult | null,
      treeRefreshKey: 0,
      uploadInput: undefined as HTMLInputElement | undefined,
      operationInput: undefined as HTMLInputElement | undefined,
      operation: null as FileOperation | null,
      pendingDeleteEntries: [] as ProjectFile[],
      deleteError: "",
      deleting: false,
    },
    {
      workspaceElement: observableRef,
      navigationElement: observableRef,
      navigationTrigger: observableRef,
      breadcrumbsElement: observableRef,
      uploadInput: observableRef,
      operationInput: observableRef,
    },
  );
  const derived = observable({
    get locationGroups(){
      const groups=new Map<string,{id:string;name:string;locations:Location[]}>();
      for(const location of ui.locations){
        const id=location.originId??'local';let group=groups.get(id);
        if(!group){group={id,name:location.originName?location.protocol?text("locationProtocol",{name:location.originName,protocol:location.protocol}):text("sharedBy",{name:location.originName}):'',locations:[]};groups.set(id,group);}
        group.locations.push(location);
      }
      return [...groups.values()];
    },
    get activeLocation() {
      return ui.locations
        .filter(
          (l) =>
            l.type === "folder" &&
            (absolutePath(ui.currentPath) === absolutePath(l.path) ||
              absolutePath(ui.currentPath).startsWith(
                absolutePath(l.path).replace(/\/$/, "") + "/",
              )),
        )
        .sort((a, b) => b.path.length - a.path.length)[0];
    },
    get activeRoot() {
      return derived.activeLocation?.id === "project"
        ? "."
        : (derived.activeLocation?.path ?? ".");
    },
    get locationName() {
      return derived.activeLocation?.name ?? text("serverLocation");
    },
    get atLocationRoot() {
      return Boolean(
        derived.activeLocation &&
          absolutePath(ui.currentPath) ===
            absolutePath(derived.activeLocation.path),
      );
    },
    get canGoBack() {
      return (
        !derived.atLocationRoot &&
        Boolean(ui.currentPath) &&
        projectParentPath(ui.currentPath) !== ui.currentPath
      );
    },
    get dirty() {
      return Boolean(ui.operation) || ui.uploading || ui.deleting;
    },
    get canUpload() {
      return (
        Boolean(ui.page) &&
        ui.page?.canWrite !== false &&
        ui.page?.operations?.upload !== false &&
        !ui.loading &&
        !ui.error &&
        !derived.dirty
      );
    },
    get projectName() {
      return (
        props.projectPath
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .pop() || text("project")
      );
    },
    get breadcrumbs() {
      const absolute = absolutePath(ui.currentPath),
        root = derived.activeLocation
          ? absolutePath(derived.activeLocation.path).replace(/\/$/, "")
          : "";
      if (root && (absolute === root || absolute.startsWith(root + "/"))) {
        const parts = absolute.slice(root.length).split("/").filter(Boolean);
        return parts.map((name, index) => ({
          name,
          path: root + "/" + parts.slice(0, index + 1).join("/"),
        }));
      }
      const value = normalizeProjectPath(ui.currentPath),
        prefix = /^(?:[a-z]:\/|\/\/[^/]+\/[^/]+\/?|\/)/i.exec(value)?.[0] ?? "";
      const parts = value.slice(prefix.length).split("/").filter(Boolean);
      return [
        ...(prefix ? [{ name: prefix, path: prefix }] : []),
        ...parts.map((name, index) => ({
          name,
          path: prefix + parts.slice(0, index + 1).join("/"),
        })),
      ];
    },
    get displayEntries() {
      return ui.searchResult?.entries ?? ui.entries;
    },
    get searchActive() {
      return ui.searchResult !== null;
    },
    get selectedEntries() {
      return derived.displayEntries.filter((entry) =>
        ui.selectedPaths.has(entry.path),
      );
    },
    get selectedEntry() {
      return derived.selectedEntries.length === 1
        ? derived.selectedEntries[0]
        : undefined;
    },
    get allEntriesSelected() {
      return (
        derived.displayEntries.length > 0 &&
        derived.displayEntries.every((entry) =>
          ui.selectedPaths.has(entry.path),
        )
      );
    },
    get someEntriesSelected() {
      return derived.displayEntries.some((entry) =>
        ui.selectedPaths.has(entry.path),
      );
    },
    get operationTitle() {
      return {
        "new-file": text("newFile"),
        "new-folder": text("newFolder"),
        rename: text("rename"),
        move: text("moveTo"),
      }[ui.operation?.kind ?? "new-file"];
    },
  });
  let navigationObserver: ResizeObserver | undefined;
  function absolutePath(value: string) {
    const path = normalizeProjectPath(value);
    return /^(?:pinory-(?:share|data):\/\/|[a-z]:\/|\/)/i.test(path)
      ? path
      : normalizeProjectPath(props.projectPath).replace(/\/$/, "") +
          (path === "." ? "" : "/" + path);
  }
  const navigationStorage = () => `pinory.files.locations:${props.projectId}`;
  let locationRequestSeq=0;
  async function loadLocations(reconcileCurrent = true) {
    const project = props.projectId,requestId=++locationRequestSeq;
    try {
      const result = await filesClient().fileLocations();
      if (project === props.projectId && requestId===locationRequestSeq){
        ui.locations = result.locations.filter(
          (location) => !location.id.startsWith("data-"),
        );
        const current=parseSharedFileReference(ui.currentPath);
        if(reconcileCurrent&&current&&!ui.locations.some(location=>parseSharedFileReference(location.path)?.id===current.id)){
          ui.recentPaths=ui.recentPaths.filter(path=>parseSharedFileReference(path)?.id!==current.id);
          const fallback=ui.locations.find(location=>location.id==='project');
          if(fallback)await openDirectory(fallback.path);
          else{directoryRequestSeq++;ui.currentPath='.';ui.page=null;ui.entries=[];ui.nextCursor=undefined;ui.error=text("sourceDisconnected");ui.loading=false;}
        }
      }
    } catch (cause) {
      if(reconcileCurrent&&project===props.projectId&&requestId===locationRequestSeq)ui.error = String(cause);
    }
  }
  async function openLocation(location: Location) {
    closeNavigation();
    if (location.type === "file") {
      props.onOpen?.({
        path: location.path,
        name: location.name,
        type: "file",
        depth: 0,
        canDelete: false,
      });
      return;
    }
    await openDirectory(location.id === "project" ? "" : location.path);
  }
  function manageLocations() {
    closeNavigation(); props.onManageSources?.(ui.currentPath || '.');
  }
  async function navigateFromSidebar(path: string) {
    closeNavigation();
    await openDirectory(path);
  }
  function closeNavigation() {
    if (!ui.navigationOpen) return;
    ui.navigationOpen = false;
    void afterAppLayout(
      () =>
        ui.navigationTrigger?.getClientRects().length &&
        ui.navigationTrigger.focus(),
    );
  }
  disposers.push(
    reaction(
      () => ui.navigationOpen,
      async (open) => {
        if (!open) return;
        await afterAppLayout();
        if (ui.navigationOpen && ui.compactNavigation)
          (
            ui.navigationElement?.querySelector<HTMLElement>(
              ".file-location-button.active",
            ) ??
            ui.navigationElement?.querySelector<HTMLElement>(
              ".file-navigation-close",
            )
          )?.focus();
      },
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => ui.currentPath,
      async () => {
        await afterAppLayout();
        if (ui.breadcrumbsElement)
          ui.breadcrumbsElement.scrollLeft = ui.breadcrumbsElement.scrollWidth;
      },
      { equals: compareStructural },
    ),
  );
  function handleNavigationKeydown(event: KeyboardEvent) {
    if (!ui.compactNavigation || !ui.navigationOpen) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeNavigation();
    }
    if (event.key !== "Tab") return;
    const controls = [
      ...ui.navigationElement!.querySelectorAll<HTMLElement>(
        'button:not(:disabled), summary, input, select, [tabindex="0"]',
      ),
    ].filter((el) => el.getClientRects().length);
    const first = controls[0],
      last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }
  let directoryRequestSeq = 0;
  let searchRequestSeq = 0;
  disposers.push(
    reaction(
      () => derived.dirty,
      (value) => props.onDirty?.(value),
      { equals: compareStructural, fireImmediately: true },
    ),
  );
  async function restoreLocation() {
    const project = props.projectId;
    const locations = loadLocations(false);
    try {
      const saved = JSON.parse(
        localStorage.getItem(navigationStorage()) ?? "[]",
      );
      ui.recentPaths = Array.isArray(saved)
        ? saved.filter((p) => typeof p === "string").slice(0, 8)
        : [];
    } catch {
      ui.recentPaths = [];
    }
    if (props.initialPath) {
      await openInitialEntry();
      return;
    }
    const recent = ui.recentPaths[0], first = recent ?? ".";
    const opening = openDirectory(first);
    const requestId = directoryRequestSeq;
    await opening;
    if (project !== props.projectId || requestId !== directoryRequestSeq || !ui.error) return;
    await locations;
    if (project !== props.projectId || requestId !== directoryRequestSeq || !ui.error) return;
    if (recent !== undefined)
      ui.recentPaths = ui.recentPaths.filter((path) => path !== recent);
    const fallback =
      ui.locations.find((location) => location.id === "project")?.path ??
      ui.locations.find((location) => location.type === "folder")?.path;
    if (fallback !== undefined && normalizeProjectPath(fallback) !== normalizeProjectPath(first))
      await openDirectory(fallback);
  }
  disposers.push(
    reaction(
      () => props.projectId,
      () => void reset(),
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => props.refreshKey,
      () => void refreshFromSource(),
      { equals: compareStructural },
    ),
  );
  disposers.push(reaction(()=>props.sourcesRevision,()=>{void loadLocations();}));
  disposers.push(
    reaction(
      () => props.navigationKey,
      () => void openInitialEntry(),
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => ui.showHidden,
      () => void refreshAll(),
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => props.defaultShowHidden,
      (value) => {
        ui.showHidden = value;
      },
      { equals: compareStructural },
    ),
  );
  async function openInitialEntry() {
    const path = normalizeProjectPath(props.initialPath);
    const directory =
      path && props.initialType !== "folder" ? projectParentPath(path) : path;
    await openDirectory(directory);
    if (
      path &&
      props.initialType !== "folder" &&
      ui.entries.some((entry) => entry.path === path)
    ) {
      ui.selectedPath = path;
      ui.selectedPaths = new Set([path]);
      ui.selectionAnchorPath = path;
    }
  }
  async function reset() {
    ui.navigationOpen = false;
    ui.currentPath = "";
    ui.selectedPath = "";
    clearSelection();
    ui.searchQuery = "";
    ui.searchResult = null;
    await restoreLocation();
  }
  async function openDirectory(path: string) {
    const requestId = ++directoryRequestSeq;
    const projectId = props.projectId;
    searchRequestSeq += 1;
    ui.loading = true;
    ui.error = "";
    ui.searchResult = null;
    ui.searchQuery = "";
    try {
      const result = await fetchProjectDirectory({
        projectId,
        path,
        showHidden: ui.showHidden,
        limit: fileListPageSize,
      });
      if (requestId !== directoryRequestSeq || projectId !== props.projectId)
        return;
      ui.currentPath = result.path;
      ui.pathInput = result.path;
      ui.page = result;
      ui.entries = result.entries;
      ui.nextCursor = result.nextCursor;
      ui.recentPaths = [
        result.path,
        ...ui.recentPaths.filter((p) => p !== result.path),
      ].slice(0, 8);
      try {
        localStorage.setItem(
          navigationStorage(),
          JSON.stringify(ui.recentPaths),
        );
      } catch {
        /* Navigation history is optional, never an access grant. */
      }
      ui.selectedPath = "";
      clearSelection();
    } catch (cause) {
      if (requestId !== directoryRequestSeq || projectId !== props.projectId)
        return;
      ui.error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (requestId === directoryRequestSeq) ui.loading = false;
    }
  }
  async function refreshAll() {
    ui.treeRefreshKey += 1;
    if (derived.searchActive) await runSearch();
    else await openDirectory(ui.currentPath);
  }
  async function refreshFromSource() {
    invalidateDirectoryCache();
    await refreshAll();
  }
  async function loadMore() {
    if (!ui.nextCursor) return;
    const projectId = props.projectId;
    const path = ui.currentPath;
    const cursor = ui.nextCursor;
    try {
    const result = await fetchProjectDirectory({
      projectId,
      path,
      cursor,
      showHidden: ui.showHidden,
      limit: fileListPageSize,
    });
    if (
      projectId !== props.projectId ||
      path !== ui.currentPath ||
      cursor !== ui.nextCursor
    )
      return;
    ui.entries = [...ui.entries, ...result.entries];
    ui.nextCursor = result.nextCursor;
    } catch (cause) {
      if (projectId === props.projectId && path === ui.currentPath && cursor === ui.nextCursor)
        ui.error = cause instanceof Error ? cause.message : String(cause);
    }
  }
  let previewTimer: ReturnType<typeof setTimeout> | undefined;
  function selectSite(entry:ProjectFile) {
    clearTimeout(previewTimer);
    const path=normalizeProjectPath(entry.path), entries:string[]=[];
    let dir=projectParentPath(path), suffix=entry.name;
    while(dir!==projectParentPath(dir) || dir===".") {
      entries.push(suffix); if(dir===".")break;
      suffix=dir.split("/").at(-1)+"/"+suffix; dir=projectParentPath(dir);
    }
    if(entries.length)ui.site={path,entries,entry:entries[0]!};
  }
  function selectEntry(entry: ProjectFile, event?: MouseEvent) {
    clearTimeout(previewTimer);
    const modifier = Boolean(event?.ctrlKey || event?.metaKey);
    const visibleEntries = derived.displayEntries;
    const clickedIndex = visibleEntries.findIndex(
      (item) => item.path === entry.path,
    );
    const anchorIndex = visibleEntries.findIndex(
      (item) => item.path === ui.selectionAnchorPath,
    );
    if (event?.shiftKey && clickedIndex >= 0 && anchorIndex >= 0) {
      const [start, end] =
        clickedIndex < anchorIndex
          ? [clickedIndex, anchorIndex]
          : [anchorIndex, clickedIndex];
      const next = modifier ? new Set(ui.selectedPaths) : new Set<string>();
      for (const item of visibleEntries.slice(start, end + 1))
        next.add(item.path);
      ui.selectedPaths = next;
    } else if (modifier) {
      toggleEntrySelection(entry);
    } else {
      ui.selectedPaths = new Set([entry.path]);
    }
    ui.selectedPath = entry.path;
    ui.selectionAnchorPath = entry.path;
    if (event && !modifier && !event.shiftKey) {
      if (window.matchMedia("(hover: none)").matches) {
        if(hasDetachedPreview(entry))props.onPreview?.(entry);else void openEntry(entry);
      }
      else if (entry.type !== "folder")
        previewTimer = setTimeout(() => props.onPreview?.(entry), 220);
    }
  }
  function toggleEntrySelection(entry: ProjectFile) {
    const next = new Set(ui.selectedPaths);
    if (next.has(entry.path)) next.delete(entry.path);
    else next.add(entry.path);
    ui.selectedPaths = next;
    ui.selectedPath = entry.path;
    ui.selectionAnchorPath = entry.path;
  }
  function toggleSelectAll() {
    if (derived.allEntriesSelected) {
      clearSelection();
      return;
    }
    ui.selectedPaths = new Set(
      derived.displayEntries.map((entry) => entry.path),
    );
    ui.selectedPath = derived.displayEntries.at(-1)?.path ?? "";
    ui.selectionAnchorPath = ui.selectedPath;
  }
  function clearSelection() {
    ui.selectedPaths = new Set();
    ui.selectedPath = "";
    ui.selectionAnchorPath = "";
  }
  async function openEntry(entry: ProjectFile) {
    clearTimeout(previewTimer);
    if (entry.type === "folder") await openDirectory(entry.path);
    else props.onOpen?.(entry);
  }
  async function runSearch() {
    if (ui.page?.operations?.search === false) return;
    const query = ui.searchQuery.trim();
    if (!query) {
      clearSearch();
      return;
    }
    const requestId = ++searchRequestSeq;
    const projectId = props.projectId;
    const path = ui.currentPath;
    ui.searching = true;
    ui.error = "";
    try {
      const result = await searchProjectDirectory({
        projectId,
        query,
        path,
        showHidden: ui.showHidden,
      });
      if (
        requestId !== searchRequestSeq ||
        projectId !== props.projectId ||
        path !== ui.currentPath
      )
        return;
      ui.searchResult = result;
      clearSelection();
    } catch (cause) {
      if (requestId !== searchRequestSeq || projectId !== props.projectId)
        return;
      ui.error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      if (requestId === searchRequestSeq) ui.searching = false;
    }
  }
  function clearSearch() {
    searchRequestSeq += 1;
    ui.searchQuery = "";
    ui.searchResult = null;
    clearSelection();
  }
  function openOperation(kind: OperationKind) {
    const selected = derived.selectedEntry;
    if (kind === "rename" && !selected) return;
    if (kind === "move" && derived.selectedEntries.length === 0) return;
    ui.operation = {
      kind,
      name: kind === "rename" ? (selected?.name ?? "") : "",
      destination: kind === "move" ? ui.currentPath : "",
      sourcePaths:
        kind === "move" || kind === "rename"
          ? derived.selectedEntries.map((entry) => entry.path)
          : [],
      busy: false,
      error: "",
    };
    if (kind !== "move") void afterAppLayout(() => ui.operationInput?.focus());
  }
  async function submitOperation() {
    const pending = ui.operation;
    if (!pending || pending.busy) return;
    pending.busy = true;
    pending.error = "";
    try {
      if (pending.kind === "new-file" || pending.kind === "new-folder") {
        await createProjectEntry({
          projectId: props.projectId,
          parentPath: ui.currentPath,
          name: pending.name,
          type: pending.kind === "new-file" ? "file" : "folder",
        });
      } else if (pending.kind === "rename") {
        const sourcePath = pending.sourcePaths[0];
        if (!sourcePath) throw new Error(text("noSelection"));
        await moveProjectEntry({
          projectId: props.projectId,
          sourcePath,
          targetDirectoryPath: projectParentPath(sourcePath),
          name: pending.name,
        });
      } else {
        if (pending.sourcePaths.length === 0) throw new Error(text("noSelection"));
        if (pending.sourcePaths.length === 1) {
          await moveProjectEntry({
            projectId: props.projectId,
            sourcePath: pending.sourcePaths[0],
            targetDirectoryPath: pending.destination,
          });
        } else {
          await moveProjectEntries({
            projectId: props.projectId,
            sourcePaths: pending.sourcePaths,
            targetDirectoryPath: pending.destination,
          });
        }
      }
      ui.operation = null;
      await changed(text("operationDone"));
    } catch (cause) {
      pending.error = cause instanceof Error ? cause.message : String(cause);
      pending.busy = false;
    }
  }
  function requestRemoveSelected() {
    requestRemoveEntries(derived.selectedEntries);
  }
  function requestRemoveEntries(selected: ProjectFile[]) {
    const deletable = selected.filter((entry) => entry.canDelete);
    if (deletable.length === 0 || ui.deleting) return;
    ui.deleteError = "";
    ui.pendingDeleteEntries = deletable;
  }
  async function confirmRemoveEntries() {
    const selected = ui.pendingDeleteEntries;
    if (selected.length === 0 || ui.deleting) return;
    ui.deleting = true;
    ui.deleteError = "";
    try {
      await deleteProjectEntries(
        props.projectId,
        selected.map((entry) => entry.path),
      );
      ui.pendingDeleteEntries = [];
      await changed(text("itemsDeleted", { v1: String(selected.length) }));
    } catch (cause) {
      ui.deleteError = text("deleteFailed", { v1: String(cause instanceof Error ? cause.message : String(cause)) });
    } finally {
      ui.deleting = false;
    }
  }
  async function referenceSelectedEntries() {
    for (const entry of derived.selectedEntries) props.onReference?.(entry);
    ui.status = text("itemsReferenced", { v1: String(derived.selectedEntries.length) });
  }
  async function handleUploadInput(event: Event) {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.files) return;
    const files = Array.from(input.files);
    input.value = "";
    await uploadFiles(files);
  }
  async function uploadFiles(files: File[]) {
    if (files.length === 0 || ui.uploading) return;
    if (!derived.canUpload) {
      reportUploadStatus(
        ui.page?.canWrite === false
          ? text("readOnlyUpload")
          : text("busyUpload"),
        true,
      );
      return;
    }
    const projectId = props.projectId,
      directory = ui.currentPath;
    ui.uploading = true;
    reportUploadStatus(text("uploadingFiles", { v1: String(files.length) }));
    let uploaded = 0;
    try {
      for (const file of files) {
        await uploadProjectFile(projectId, directory, file);
        uploaded++;
      }
      await changed(text("uploadedFiles", { v1: String(uploaded) }));
      reportUploadStatus(ui.status);
    } catch (cause) {
      reportUploadStatus(
        text("uploadFailed", { v1: String(uploaded ? text("partiallyUploaded", { v1: String(uploaded) }) : ""), v2: String(cause instanceof Error ? cause.message : String(cause)) }),
        true,
      );
      if (uploaded > 0) {
        props.onChanged?.();
        await refreshAll();
      }
    } finally {
      ui.uploading = false;
    }
  }
  function reportUploadStatus(message: string, failed = false) {
    ui.status = message;
    props.onUploadStatus?.(message, failed);
  }
  async function changed(message: string) {
    clearSelection();
    ui.status = message;
    props.onChanged?.();
    await refreshAll();
  }
  async function copyPath(absolute: boolean) {
    const selected = derived.selectedEntry;
    if (!selected) return;
    const value = absolute
      ? (/^(?:[a-z]:[\\/]|[\\/])/i.test(selected.path)
          ? selected.path
          : `${props.projectPath.replace(/[\\/]+$/, "")}/${selected.path}`
        ).replace(/\\/g, "/")
      : selected.path;
    await navigator.clipboard.writeText(value);
    ui.status = absolute ? text("absolutePathCopied") : text("relativePathCopied");
  }
  function downloadUrl(entry: ProjectFile) {
    return fileUrl("download", { path: entry.path });
  }
  async function navigateBack() {
    if (derived.canGoBack)
      await openDirectory(projectParentPath(ui.currentPath));
  }
  function isImageEntry(entry: ProjectFile) {
    if (entry.type !== "file") return false;
    const extension = (
      entry.extension ??
      entry.name.split(".").pop() ??
      ""
    ).toLowerCase();
    return [
      "png",
      "jpg",
      "jpeg",
      "gif",
      "webp",
      "bmp",
      "avif",
      "svg",
      "ico",
      "tif",
      "tiff",
    ].includes(extension);
  }
  function formatBytes(bytes: number) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
  }
  function formatModifiedAt(value?: string) {
    if (!value) return "";
    const date = new Date(value);
    return Number.isNaN(date.getTime())
      ? ""
      : new Intl.DateTimeFormat(language.current(), {
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        }).format(date);
  }
  mounts.push(() => {
    navigationObserver = new ResizeObserver(([entry]) => {
      ui.compactNavigation = entry.contentRect.width <= 600;
      if (!ui.compactNavigation) ui.navigationOpen = false;
    });
    if (ui.workspaceElement) navigationObserver.observe(ui.workspaceElement);
    void restoreLocation();
  });
  disposers.push(() => {
    directoryRequestSeq++;
    searchRequestSeq++;
    navigationObserver?.disconnect();
  });
  disposers.push(() => clearTimeout(previewTimer));
  const refs = {
    workspaceElement: (
      element: NonNullable<typeof ui.workspaceElement> | null,
    ) => {
      ui.workspaceElement = element ?? undefined;
    },
    navigationElement: (
      element: NonNullable<typeof ui.navigationElement> | null,
    ) => {
      ui.navigationElement = element ?? undefined;
    },
    navigationTrigger: (
      element: NonNullable<typeof ui.navigationTrigger> | null,
    ) => {
      ui.navigationTrigger = element ?? undefined;
    },
    breadcrumbsElement: (
      element: NonNullable<typeof ui.breadcrumbsElement> | null,
    ) => {
      ui.breadcrumbsElement = element ?? undefined;
    },
    uploadInput: (element: NonNullable<typeof ui.uploadInput> | null) => {
      ui.uploadInput = element ?? undefined;
    },
    operationInput: (element: NonNullable<typeof ui.operationInput> | null) => {
      ui.operationInput = element ?? undefined;
    },
  };
  return {
    api: {
      refresh: refreshFromSource,
      uploadFiles,
      get canUpload() {
        return derived.canUpload;
      },
      get currentPath() {
        return ui.currentPath;
      },
      async navigate(path: string) {
        const link = resolveFileLink(
          path || props.projectPath,
          props.projectPath,
        );
        if (link.kind !== "file") throw new Error(text("invalidFolderPath"));
        await openDirectory(link.path);
        if (ui.error || ui.currentPath !== link.path)
          throw new Error(ui.error || "Navigation not applied");
        return { path: ui.currentPath };
      },
    },
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <section
          ref={refs.workspaceElement}
          className={appClasses("file-workspace", {
            "navigation-open": ui.navigationOpen,
          })}
        >
          <header className={appClasses("file-workspace-topbar")}>
            <button
              ref={refs.navigationTrigger}
              type="button"
              title={text("browseLocations")}
              aria-label={text("browseLocations")}
              aria-expanded={ui.navigationOpen}
              aria-controls="file-location-navigation"
              className={appClasses(
                "file-toolbar-button file-navigation-toggle",
              )}
              onClick={() => {
                (() => {
                  ui.navigationOpen = !ui.navigationOpen;
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <rect x="3" y="4" width={18} height={16} rx="2" />
                <path d="M9 4v16" />
              </svg>
            </button>
            <button
              type="button"
              title={text("goToParent")}
              aria-label={text("goToParent")}
              disabled={!derived.canGoBack || ui.loading}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  void navigateBack();
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="m15 18-6-6 6-6" />
              </svg>
            </button>
            <nav
              ref={refs.breadcrumbsElement}
              aria-label={text("currentFolder")}
              className={appClasses("file-breadcrumbs")}
            >
              {derived.activeLocation ? (
                <button
                  type="button"
                  aria-current={derived.atLocationRoot ? "location" : undefined}
                  title={derived.activeLocation.path}
                  onClick={() => {
                    (() => {
                      void openDirectory(derived.activeRoot);
                    })();
                  }}
                >
                  {derived.locationName}
                </button>
              ) : null}
              {(derived.breadcrumbs ?? []).map((crumb, index) => (
                <Fragment key={crumb.path}>
                  {derived.activeLocation || index > 0 ? (
                    <span aria-hidden="true">{"/"}</span>
                  ) : null}
                  <button
                    type="button"
                    aria-current={
                      absolutePath(crumb.path) === absolutePath(ui.currentPath)
                        ? "location"
                        : undefined
                    }
                    title={crumb.path}
                    onClick={() => {
                      (() => {
                        void openDirectory(crumb.path);
                      })();
                    }}
                  >
                    {crumb.name}
                  </button>
                </Fragment>
              ))}
            </nav>
            <button
              type="button"
              title={text("enterServerPath")}
              aria-expanded={ui.showPathInput}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  ui.showPathInput = !ui.showPathInput;
                })();
              }}
            >
              {text("path")}
            </button>
          </header>
          {ui.showPathInput ? (
            <form
              className={appClasses("file-path-form")}
              onSubmit={(event) => {
                (() => {
                  event.preventDefault();
                  void openDirectory(ui.pathInput);
                })();
              }}
            >
              <input
                value={ui.pathInput ?? ""}
                aria-label={text("serverFolderPath")}
                placeholder={text("pathHint")}
                onChange={(event) => {
                  (() => {
                    ui.pathInput = event.currentTarget
                      .value as typeof ui.pathInput;
                  })();
                }}
              />
              <button type="submit" disabled={ui.loading}>
                {text("go")}
              </button>
            </form>
          ) : null}
          <div className={appClasses("file-workspace-toolbar")}>
            <button
              type="button"
              title={ui.page?.operations?.createFile === false ? text("managedCreateUnsupported") : text("newFile")}
              aria-label={text("newFile")}
              disabled={ui.page?.canWrite === false || ui.page?.operations?.createFile === false}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  openOperation("new-file");
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M6 3h8l4 4v14H6V3Z" />
                <path d="M14 3v5h5M12 11v6M9 14h6" />
              </svg>
            </button>
            <button
              type="button"
              title={text("newFolder")}
              aria-label={text("newFolder")}
              disabled={ui.page?.canWrite === false}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  openOperation("new-folder");
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
                <path d="M12 10v6M9 13h6" />
              </svg>
            </button>
            <button
              type="button"
              title={ui.page?.operations?.upload === false ? text("managedUploadUnsupported") : text("uploadHere")}
              aria-label={text("uploadHere")}
              disabled={!derived.canUpload}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  ui.uploadInput?.click();
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 16V4m-5 5 5-5 5 5" />
                <path d="M5 20h14" />
              </svg>
            </button>
            <input
              ref={refs.uploadInput}
              type="file"
              multiple={true}
              className={appClasses("file-workspace-input")}
              onChange={(event) => {
                (() => {
                  void handleUploadInput(event as unknown as Event);
                })();
              }}
            />
            <button
              type="button"
              title={text("refreshFolder")}
              aria-label={text("refreshFolder")}
              disabled={ui.loading}
              className={appClasses("file-toolbar-button")}
              onClick={() => {
                (() => {
                  void refreshFromSource();
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 12a9 9 0 0 1-15.4 6.4" />
                <path d="M3 12A9 9 0 0 1 18.4 5.6" />
                <path d="M18 2v4h-4M6 22v-4h4" />
              </svg>
            </button>
            <button
              type="button"
              title={text("showHidden")}
              aria-label={text("showHidden")}
              className={appClasses("file-toolbar-button", {
                active: ui.showHidden,
              })}
              onClick={() => {
                (() => {
                  ui.showHidden = !ui.showHidden;
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
            <form
              className={appClasses("file-search")}
              onSubmit={(event) => {
                (() => {
                  event.preventDefault();
                  void runSearch();
                })();
              }}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m20 20-4-4" />
              </svg>
              <input
                value={ui.searchQuery ?? ""}
                type="search"
                placeholder={text("searchFiles")}
                aria-label={text("searchFiles")}
                disabled={!ui.page || ui.loading || ui.page.operations?.search === false}
                title={ui.page?.operations?.search === false ? text("remoteSearchUnsupported") : undefined}
                onChange={(event) => {
                  (() => {
                    ui.searchQuery = event.currentTarget
                      .value as typeof ui.searchQuery;
                  })();
                }}
              />
              {ui.searchQuery ? (
                <button
                  type="button"
                  title={text("clearSearch")}
                  aria-label={text("clearSearch")}
                  onClick={() => {
                    (() => {
                      clearSearch();
                    })();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              ) : null}
            </form>
            <span className={appClasses("file-toolbar-spacer")} />
            {derived.selectedEntries.length > 0 ? (
              <>
                <span className={appClasses("file-selection-summary")}>
                  {text("selectionCount", { count: derived.selectedEntries.length })}
                </span>
                <button
                  type="button"
                  title={text("addReference")}
                  aria-label={text("addReference")}
                  className={appClasses("file-toolbar-button")}
                  onClick={() => {
                    (() => {
                      void referenceSelectedEntries();
                    })();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
                    <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
                  </svg>
                </button>
                {derived.selectedEntry?.type === "file" ? (
                  <a
                    href={downloadUrl(derived.selectedEntry)}
                    download={true}
                    title={text("download")}
                    aria-label={text("download")}
                    className={appClasses("file-toolbar-button")}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 4v12m-5-5 5 5 5-5" />
                      <path d="M5 20h14" />
                    </svg>
                  </a>
                ) : null}
                {derived.selectedEntries.length === 1 &&
                derived.selectedEntry?.canWrite !== false ? (
                  <button
                    type="button"
                    title={text("rename")}
                    aria-label={text("rename")}
                    className={appClasses("file-toolbar-button")}
                    onClick={() => {
                      (() => {
                        openOperation("rename");
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                  </button>
                ) : null}
                {derived.selectedEntries.every(
                  (entry) => entry.canWrite !== false,
                ) ? (
                  <button
                    type="button"
                    title={text("move")}
                    aria-label={text("move")}
                    className={appClasses("file-toolbar-button")}
                    onClick={() => {
                      (() => {
                        openOperation("move");
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h9v11H3Z" />
                      <path d="m11 11 3 3m0-3-3 3" />
                    </svg>
                  </button>
                ) : null}
                {derived.selectedEntries.length === 1 ? (
                  <button
                    type="button"
                    title={text("copyRelativePath")}
                    aria-label={text("copyRelativePath")}
                    className={appClasses("file-toolbar-button")}
                    onClick={() => {
                      (() => {
                        void copyPath(false);
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <rect x="8" y="8" width={11} height={11} rx="2" />
                      <path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" />
                    </svg>
                  </button>
                ) : null}
                {derived.selectedEntries.every((entry) => entry.canDelete) ? (
                  <button
                    type="button"
                    title={text("deleteSelection")}
                    aria-label={text("deleteSelection")}
                    className={appClasses("file-toolbar-button danger")}
                    onClick={() => {
                      (() => {
                        requestRemoveSelected();
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6" />
                    </svg>
                  </button>
                ) : null}
                <button
                  type="button"
                  title={text("clearSelection")}
                  aria-label={text("clearSelection")}
                  className={appClasses("file-toolbar-button")}
                  onClick={() => {
                    (() => {
                      clearSelection();
                    })();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="m7 7 10 10M17 7 7 17" />
                  </svg>
                </button>
              </>
            ) : null}
          </div>
          <div className={appClasses("file-workspace-body")}>
            {ui.navigationOpen ? (
              <button
                type="button"
                tabIndex={-1}
                aria-label={text("collapseLocations")}
                className={appClasses("file-navigation-backdrop")}
                onClick={() => {
                  (() => {
                    closeNavigation();
                  })();
                }}
              />
            ) : null}
            <aside
              id="file-location-navigation"
              ref={refs.navigationElement}
              role={
                ui.compactNavigation && ui.navigationOpen ? "dialog" : undefined
              }
              aria-modal={
                ui.compactNavigation && ui.navigationOpen ? true : undefined
              }
              aria-label={text("locationsAndFolders")}
              className={appClasses("file-folder-pane")}
              onKeyDown={(event) => {
                (() => {
                  handleNavigationKeydown(event as unknown as KeyboardEvent);
                })();
              }}
            >
              <header className={appClasses("file-navigation-heading")}>
                <strong>{text("locations")}</strong>
                <button
                  type="button"
                  aria-label={text("collapseLocations")}
                  className={appClasses(
                    "file-toolbar-button file-navigation-close",
                  )}
                  onClick={() => {
                    (() => {
                      closeNavigation();
                    })();
                  }}
                >
                  {"×"}
                </button>
              </header>
              <nav
                aria-label={text("fileLocations")}
                className={appClasses("file-location-links")}
              >
                {derived.locationGroups.map(group=><section key={group.id} className={appClasses('file-source-section')}>
                  {group.name&&<button type="button" className="file-source-heading" title={group.name}
                    aria-expanded={!ui.collapsedSources.has(group.id)}
                    onClick={()=>{const collapsed=new Set(ui.collapsedSources);if(collapsed.has(group.id))collapsed.delete(group.id);else collapsed.add(group.id);ui.collapsedSources=collapsed;}}>
                    <span>{group.name}</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d={ui.collapsedSources.has(group.id)?'m6 4 4 4-4 4':'m4 6 4 4 4-4'}/></svg>
                  </button>}
                  {(!group.name||!ui.collapsedSources.has(group.id))&&group.locations.map((location) => (
                  <section
                    key={location.id}
                    className={appClasses("file-location-group")}
                  >
                    <button
                      type="button"
                      title={location.path}
                      aria-current={
                        derived.activeLocation?.id === location.id &&
                        derived.atLocationRoot
                          ? "location"
                          : undefined
                      }
                      className={appClasses("file-location-button", {
                        active: derived.activeLocation?.id === location.id,
                      })}
                      onClick={() => {
                        (() => {
                          void openLocation(location);
                        })();
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        {location.type === "folder" ? (
                          <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
                        ) : (
                          <path d="M6 3h8l4 4v14H6V3Zm8 0v5h5" />
                        )}
                      </svg>
                      <span>{location.name}</span>
                      {location.access === "read" ? (
                        <svg className="file-location-lock" viewBox="0 0 24 24" role="img" aria-label={text("readOnly")}><rect x="6" y="10" width="12" height="10" rx="2"/><path d="M9 10V7a3 3 0 0 1 6 0v3"/></svg>
                      ) : null}
                    </button>
                    {ui.page && derived.activeLocation?.id === location.id ? (
                      <ProjectDirectoryTree
                        rootPath={derived.activeRoot}
                        projectId={props.projectId}
                        refreshKey={ui.treeRefreshKey}
                        showHidden={ui.showHidden}
                        selectedPath={ui.currentPath}
                        foldersOnly={true}
                        onActivate={(event) => {
                          (() => {
                            void navigateFromSidebar(event.path);
                          })();
                        }}
                      />
                    ) : null}
                  </section>
                ))}</section>)}
                {!derived.activeLocation && ui.page ? (
                  <section className={appClasses("file-location-group")}>
                    <strong className={appClasses("file-navigation-caption")}>
                      {text("currentServerFolder")}
                    </strong>
                    <ProjectDirectoryTree
                      rootPath={ui.currentPath}
                      projectId={props.projectId}
                      refreshKey={ui.treeRefreshKey}
                      showHidden={ui.showHidden}
                      selectedPath={ui.currentPath}
                      foldersOnly={true}
                      onActivate={(event) => {
                        (() => {
                          void navigateFromSidebar(event.path);
                        })();
                      }}
                    />
                  </section>
                ) : null}
              </nav>
              {ui.recentPaths.length ? (
                <details className={appClasses("file-recent-locations")}>
                  <summary>{text("recentLocations")}</summary>
                  {(ui.recentPaths ?? []).map((recent) => (
                    <button
                      key={recent}
                      type="button"
                      title={absolutePath(recent)}
                      onClick={() => {
                        (() => {
                          void navigateFromSidebar(recent);
                        })();
                      }}
                    >
                      {recent.split(/[\\/]/).pop() || derived.projectName}
                    </button>
                  ))}
                </details>
              ) : null}
              <div className="file-navigation-actions"><button
                type="button"
                className={appClasses("file-manage-locations")}
                onClick={() => {
                  (() => {
                    void manageLocations();
                  })();
                }}
              >
                {text("manageSharedLocations")}
              </button>
              <button type="button" className="file-manage-locations" onClick={()=>{closeNavigation();props.onConnectServer?.();}}>{text("connectServerAction")}</button>
              </div>
            </aside>
            <section className={appClasses("file-list-pane")} aria-busy={ui.loading || ui.searching}>
              <div className={appClasses("file-list-head")}>
                <input
                  type="checkbox"
                  checked={derived.allEntriesSelected}
                  ref={(element) => {
                    if (element)
                      element.indeterminate =
                        derived.someEntriesSelected &&
                        !derived.allEntriesSelected;
                  }}
                  aria-label={text("selectListedItems")}
                  onChange={() => {
                    (() => {
                      toggleSelectAll();
                    })();
                  }}
                />
                <span>{text("name")}</span>
                <span>{text("size")}</span>
                <span>{text("modifiedAt")}</span>
                <span />
              </div>
              {ui.loading || ui.searching ? (
                <div className={appClasses("file-workspace-status")} role="status">
                  {text("loadingList")}
                </div>
              ) : ui.error ? (
                <div className={appClasses("file-workspace-status error")}>
                  {ui.error}
                </div>
              ) : derived.displayEntries.length === 0 ? (
                <div className={appClasses("file-workspace-status")}>
                  {text("emptyFolder")}
                </div>
              ) : (
                <div
                  role="listbox"
                  aria-label={
                    derived.searchActive ? text("searchResults") : text("folderItems")
                  }
                  tabIndex={0}
                  className={appClasses("file-list")}
                  onKeyDown={(event) => {
                    (() => {
                      if (!event.ctrlKey || event.key !== "a") return;
                      event.preventDefault();
                      toggleSelectAll();
                    })();
                    (() => {
                      if (!event.metaKey || event.key !== "a") return;
                      event.preventDefault();
                      toggleSelectAll();
                    })();
                    (() => {
                      if (event.key !== "Delete") return;
                      event.preventDefault();
                      requestRemoveSelected();
                    })();
                  }}
                >
                  {(derived.displayEntries ?? []).map((entry) => (
                    <div
                      key={entry.path}
                      role="option"
                      tabIndex={0}
                      aria-selected={ui.selectedPaths.has(entry.path)}
                      className={appClasses("file-list-row", {
                        selected: ui.selectedPaths.has(entry.path),
                      })}
                      onClick={(event) => {
                        (() => {
                          selectEntry(entry, event as unknown as MouseEvent);
                        })();
                      }}
                      onDoubleClick={() => {
                        (() => {
                          void openEntry(entry);
                        })();
                      }}
                      onKeyDown={(event) => {
                        (() => {
                          if (event.key !== "Enter") return;
                          event.preventDefault();
                          void openEntry(entry);
                        })();
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={ui.selectedPaths.has(entry.path)}
                        aria-label={text("selectEntry", { v1: String(entry.name) })}
                        onClick={(event) => {
                          (() => {
                            event.stopPropagation();
                          })();
                        }}
                        onChange={() => {
                          (() => {
                            toggleEntrySelection(entry);
                          })();
                        }}
                      />
                      <span className={appClasses("file-list-name")}>
                        {entry.type === "folder" ? (
                          <svg
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            className={appClasses("file-entry-icon folder")}
                          >
                            <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
                          </svg>
                        ) : entry.type === "symlink" ? (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
                            <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
                          </svg>
                        ) : isImageEntry(entry) ? (
                          <svg
                            viewBox="0 0 24 24"
                            aria-hidden="true"
                            className={appClasses("file-entry-icon image")}
                          >
                            <rect x="3" y="3" width={18} height={18} rx="3" />
                            <circle cx="8.5" cy="8.5" r="1.5" />
                            <path d="m3 17 5-5 4 4 4-6 5 7" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 3h8l4 4v14H6V3Z" />
                            <path d="M14 3v5h5" />
                          </svg>
                        )}
                        <span>
                          <strong>{entry.name}</strong>
                          {derived.searchActive ? <em>{entry.path}</em> : null}
                        </span>
                      </span>
                      <span>
                        {entry.type === "file"
                          ? formatBytes(entry.size ?? 0)
                          : ""}
                      </span>
                      <span>{formatModifiedAt(entry.modifiedAt)}</span>
                      <span className={appClasses("file-list-row-actions")}>
                        {entry.type==="file" && /\.html?$/i.test(entry.name) && !/^pinory-(?:data|share):/i.test(entry.path) && <button type="button" className={appClasses("file-row-action")} title={text("previewSite")} aria-label={text("previewSite")} onClick={event=>{event.stopPropagation();selectSite(entry);}}><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/></svg></button>}
                        {entry.type === "file" ? (
                          <a
                            href={downloadUrl(entry)}
                            download={entry.name}
                            title={text("download")}
                            aria-label={text("download")}
                            className={appClasses("file-row-action")}
                            onClick={(event) => {
                              (() => {
                                event.stopPropagation();
                              })();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M12 4v12m-5-5 5 5 5-5" />
                              <path d="M5 20h14" />
                            </svg>
                          </a>
                        ) : null}
                        {entry.type === "file" ? (
                          <button
                            type="button"
                            title={text("addReference")}
                            aria-label={text("addReference")}
                            className={appClasses("file-row-action")}
                            onClick={(event) => {
                              (() => {
                                event.stopPropagation();
                                props.onReference?.(entry);
                              })();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
                              <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
                            </svg>
                          </button>
                        ) : null}
                        {entry.canWrite !== false ? (
                          <button
                            type="button"
                            title={text("rename")}
                            aria-label={text("rename")}
                            className={appClasses("file-row-action")}
                            onClick={(event) => {
                              (() => {
                                event.stopPropagation();
                                selectEntry(entry);
                                openOperation("rename");
                              })();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M12 20h9" />
                              <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                            </svg>
                          </button>
                        ) : null}
                        {entry.canDelete ? (
                          <button
                            type="button"
                            title={text("delete")}
                            aria-label={text("delete")}
                            onClick={(event) => {
                              (() => {
                                event.stopPropagation();
                                requestRemoveEntries([entry]);
                              })();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M3 6h18M8 6V4h8v2M19 6l-1 15H6L5 6M10 11v6M14 11v6" />
                            </svg>
                          </button>
                        ) : null}
                      </span>
                    </div>
                  ))}
                  {ui.nextCursor && !derived.searchActive ? (
                    <button
                      type="button"
                      className={appClasses("file-list-more")}
                      onClick={() => {
                        (() => {
                          void loadMore();
                        })();
                      }}
                    >
                      {text("loadMore")}
                    </button>
                  ) : null}
                </div>
              )}
            </section>
          </div>
          <footer className={appClasses("file-workspace-footer")}>
            <span>{ui.status || text("itemCount", { v1: String(derived.displayEntries.length) })}</span>
            {ui.searchResult?.truncated ? <span>{text("truncatedResults")}</span> : null}
          </footer>
          {ui.site && <div className={appClasses("file-operation-backdrop")} onKeyDown={e=>{if(e.key==="Escape")ui.site=null;}}><section role="dialog" aria-modal="true" aria-label={text("previewSite")} className={appClasses("file-operation-dialog")}><header><strong>{text("previewSite")}</strong></header><label>{text("siteDirectory")}<select autoFocus value={ui.site.entry} onChange={e=>{if(ui.site)ui.site.entry=e.currentTarget.value;}}>{ui.site.entries.map(entry=><option key={entry} value={entry}>{ui.site!.path.slice(0,-entry.length).replace(/\/$/,"") || "."}</option>)}</select></label><footer><button type="button" onClick={()=>{ui.site=null;}}>{text("cancel")}</button><button type="button" onClick={()=>{const site=ui.site!;ui.site=null;void filesClient().previewDocument(site.path,{handler:"self",siteEntry:site.entry}).catch(err=>{ui.error=String(err);});}}>{text("previewSite")}</button></footer></section></div>}
          {ui.operation ? (
            <div
              className={appClasses("file-operation-backdrop")}
              onClick={(event) => {
                (() => {
                  if (event.target !== event.currentTarget) return;
                  ui.operation = null;
                })();
              }}
            >
              <section className={appClasses("file-operation-dialog")}>
                <header>
                  <strong>{derived.operationTitle}</strong>
                  <button
                    type="button"
                    title={text("close")}
                    aria-label={text("close")}
                    onClick={() => {
                      (() => {
                        ui.operation = null;
                      })();
                    }}
                  >
                    {"×"}
                  </button>
                </header>
                {ui.operation.kind !== "move" ? (
                  <label>
                    {text("name")}
                    <input
                      ref={refs.operationInput}
                      value={ui.operation.name ?? ""}
                      type="text"
                      onChange={(event) => {
                        (() => {
                          if (!ui.operation) return;
                          ui.operation.name = event.currentTarget
                            .value as typeof ui.operation.name;
                        })();
                      }}
                      onKeyDown={(event) => {
                        (() => {
                          if (event.key !== "Enter") return;
                          void submitOperation();
                        })();
                      }}
                    />
                  </label>
                ) : (
                  <>
                    <div className={appClasses("file-operation-destination")}>
                      {ui.operation.destination || derived.projectName}
                    </div>
                    <select
                      value={ui.operationRoot ?? ""}
                      aria-label={text("moveDestination")}
                      onChange={(event) => {
                        (() => {
                          ui.operationRoot = event.currentTarget
                            .value as typeof ui.operationRoot;
                        })();
                        (() => {
                          ui.operation &&
                            (ui.operation.destination = ui.operationRoot);
                        })();
                      }}
                    >
                      {(
                        ui.locations.filter(
                          (l) => l.type === "folder" && l.access === "edit",
                        ) ?? []
                      ).map((location) => (
                        <option key={location.id} value={location.path}>
                          {location.name}
                        </option>
                      ))}
                    </select>
                    <ProjectDirectoryTree
                      rootPath={ui.operationRoot}
                      projectId={props.projectId}
                      refreshKey={ui.treeRefreshKey}
                      showHidden={ui.showHidden}
                      selectedPath={ui.operation.destination}
                      foldersOnly={true}
                      onActivate={(event) => {
                        (() => {
                          ui.operation &&
                            (ui.operation.destination = event.path);
                        })();
                      }}
                    />
                  </>
                )}
                {ui.operation.error ? (
                  <p className={appClasses("file-operation-error")}>
                    {ui.operation.error}
                  </p>
                ) : null}
                <footer>
                  <button
                    type="button"
                    onClick={() => {
                      (() => {
                        ui.operation = null;
                      })();
                    }}
                  >
                    {text("cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={ui.operation.busy}
                    className={appClasses("primary")}
                    onClick={() => {
                      (() => {
                        void submitOperation();
                      })();
                    }}
                  >
                    {ui.operation.busy ? text("working") : text("confirm")}
                  </button>
                </footer>
              </section>
            </div>
          ) : null}
          {ui.pendingDeleteEntries.length > 0 ? (
            <div
              className={appClasses("file-operation-backdrop")}
              onClick={(event) => {
                (() => {
                  if (event.target !== event.currentTarget) return;
                  ui.pendingDeleteEntries = [];
                })();
              }}
            >
              <section
                className={appClasses(
                  "file-operation-dialog file-delete-dialog",
                )}
              >
                <header>
                  <strong>
                    {text("deleteCount", { count: ui.pendingDeleteEntries.length })}
                  </strong>
                  <button
                    type="button"
                    title={text("close")}
                    aria-label={text("close")}
                    onClick={() => {
                      (() => {
                        ui.pendingDeleteEntries = [];
                      })();
                    }}
                  >
                    {"×"}
                  </button>
                </header>
                <p>{text("deleteWarning")}</p>
                <ul>
                  {(ui.pendingDeleteEntries.slice(0, 8) ?? []).map((entry) => (
                    <li key={entry.path}>{entry.path}</li>
                  ))}
                  {ui.pendingDeleteEntries.length > 8 ? (
                    <li>
                      {text("moreItems", { count: ui.pendingDeleteEntries.length - 8 })}
                    </li>
                  ) : null}
                </ul>
                {ui.deleteError ? (
                  <p className={appClasses("file-operation-error")}>
                    {ui.deleteError}
                  </p>
                ) : null}
                <footer>
                  <button
                    type="button"
                    disabled={ui.deleting}
                    onClick={() => {
                      (() => {
                        ui.pendingDeleteEntries = [];
                      })();
                    }}
                  >
                    {text("cancel")}
                  </button>
                  <button
                    type="button"
                    disabled={ui.deleting}
                    className={appClasses("danger")}
                    onClick={() => {
                      (() => {
                        void confirmRemoveEntries();
                      })();
                    }}
                  >
                    {ui.deleting ? text("deleting") : text("confirmDelete")}
                  </button>
                </footer>
              </section>
            </div>
          ) : null}
        </section>
      </>
    ),
  };
}
export type FileWorkspaceHandle = ReturnType<
  typeof createFileWorkspaceController
>["api"];
import { hasDetachedPreview } from "./detached-preview";
