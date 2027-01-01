import { text } from "./language";
import { FileSourcesPanel } from './FileSourcesPanel.tsx';
import {
compareStructural,
observable,
observableRef,
reaction
} from "mobx";
import { Observer } from "mobx-react-lite";
import { useImperativeHandle,type Ref } from "react";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import {
afterAppLayout,
appClasses,
useAppController,
} from "../../../extension-runtime/react-controller";
import { mergeText } from "../../../extension-runtime/text-merge";
import { fileUrl,filesClient,type FilesClient } from "./client";
import FilePreviewPanel from "./FilePreviewPanel";
import type { FileWorkspaceHandle } from "./FileWorkspace";
import FileWorkspace from "./FileWorkspace";
import type { FilePreview,ProjectFile } from "./types";
type AppNavigation = {
  path: string;
  type: "file" | "folder";
  revision: number;
  fragment?: string;
  line?: number;
};
type PreviewTarget = ProjectFile & {
  fragment?: string;
  line?: number;
};
type Props = {
  projectId: string;
  projectPath: string;
  refreshKey?: number;
  sourcesRevision?: number;
  navigation?: AppNavigation;
  active?: boolean;
  config?: Record<string, unknown>;
} & {
  onClose?: (...args: []) => void;
  onDirty?: (...args: [value: boolean]) => void;
  onReference?: (...args: [entry: ProjectFile]) => void;
  onChanged?: (...args: [reloaded: boolean]) => void;
  onImage?: (
    ...args: [
      value: {
        src: string;
        downloadUrl: string;
        name: string;
        path: string;
        mimeType: string;
        size: number;
      },
    ]
  ) => void;
  ref?: Ref<FilesHandle>;
};
export default function Files(input: Props) {
  const controller = useAppController(createFilesController, {
    ...{ refreshKey: 0, active: true, config: {} },
    ...input,
  });
  useImperativeHandle(input.ref, () => controller?.api as FilesHandle, [
    controller,
  ]);
  return controller && <Observer>{controller.render}</Observer>;
}
function createFilesController(
  props: Props & Required<Pick<Props, "refreshKey" | "active" | "config">>,
) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      preview: null as FilePreview | null,
      previewLocation: {} as {
        fragment?: string;
        line?: number;
      },
      workspace: null as FileWorkspaceHandle | null,
      sourcePath: null as string | null,
      sourceConnect: false,
      previewPath: "",
      draft: "",
      editing: false,
      saving: false,
      sharing: false,
      workspaceDirty: false,
      mode: "source" as "preview" | "source",
      wrap: props.config.previewWrap !== false,
      localRefresh: 0,
      status: "",
      failed: false,
      dragDepth: 0,
      agentRequestId: "",
      pending: null as {
        entry?: PreviewTarget;
        associated?: boolean;
      } | null,
      aiPending: false,
      candidate: null as {
        text: string;
        sourceRevision: string;
        path: string;
        sourceDraft: string;
      } | null,
    },
    { workspace: observableRef },
  );
  const derived = observable({
    get dirty() {
      return (
        ui.saving || (ui.editing && ui.draft !== (ui.preview?.content ?? ""))
      );
    },
    get downloadUrl() {
      return fileUrl("download", { path: ui.previewPath });
    },
    get sourceUrl() {
      return ui.preview?.contentBase64
        ? `data:${ui.preview.mime};base64,${ui.preview.contentBase64}`
        : derived.downloadUrl + "&inline=1";
    },
  });
  disposers.push(
    reaction(
      () => props.config.previewWrap,
      (value) => {
        ui.wrap = value !== false;
      },
      { equals: compareStructural },
    ),
  );
  function hasFiles(event: DragEvent) {
    return Array.from(event.dataTransfer?.types ?? []).includes("Files");
  }
  function handleDragEnter(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    ui.dragDepth++;
  }
  function handleDragOver(event: DragEvent) {
    if (!hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer)
      event.dataTransfer.dropEffect = ui.workspace?.canUpload ? "copy" : "none";
  }
  function handleDragLeave(event: DragEvent) {
    if (!hasFiles(event)) return;
    ui.dragDepth = Math.max(0, ui.dragDepth - 1);
  }
  async function handleDrop(event: DragEvent) {
    ui.dragDepth = 0;
    if (!hasFiles(event)) return;
    event.preventDefault();
    // Read synchronously: the browser clears the drag data after dispatch.
    const files = Array.from(event.dataTransfer?.files ?? []);
    await ui.workspace?.uploadFiles(files);
  }
  function setUploadStatus(message: string, error: boolean) {
    ui.status = message;
    ui.failed = error;
  }
  let versionTimer: ReturnType<typeof setTimeout> | undefined;
  async function checkVersion() {
    try {
      if (
        alive &&
        props.active &&
        !document.hidden &&
        ui.preview &&
        !ui.saving
      ) {
        const path = ui.previewPath;
        const response = await fetch(fileUrl("revision", { path }), {
            signal: controller.signal,
          }),
          result = await response.json();
        if (!alive || ui.previewPath !== path || !ui.preview) return;
        if (!response.ok) {
          ui.preview.canWrite = false;
          ui.status = text("originalUnavailable", { v1: String(result.error ?? response.status) });
          ui.failed = true;
          return;
        }
        ui.preview.canWrite = result.canWrite !== false;
        if (result.revision !== ui.preview.revision) {
          if (derived.dirty) {
            if (!previewRefreshPending) {
              previewRefreshPending = true;
              if (!ui.failed)
                ui.status =
                  text("originalUpdated");
            }
          } else await refreshPreview();
        }
      }
    } catch {
      /* Retry on the next visible interval; never discard a draft. */
    } finally {
      if (alive) versionTimer = setTimeout(checkVersion, 5000);
    }
  }
  versionTimer = setTimeout(checkVersion, 5000);
  const controller = new AbortController();
  let previewController: AbortController | undefined;
  let requestRevision = 0;
  let alive = true;
  let previewRefreshPending = false;
  let receivingFile = false;
  disposers.push(
    reaction(
      () => derived.dirty || ui.workspaceDirty,
      (value) => props.onDirty?.(value),
      { equals: compareStructural, fireImmediately: true },
    ),
  );
  async function openPreviewLink(href: string) {
    const link = resolveFileLink(href, props.projectPath, ui.preview?.path);
    if (link.kind === "invalid") {
      ui.status = link.message;
      ui.failed = true;
      return;
    }
    if (link.kind === "external") {
      try {
        await filesClient().openLink(link.url);
      } catch (error) {
        ui.failed = true;
        ui.status = String(error);
      }
    } else if (link.kind === "file")
      await requestOpen({
        path: link.path,
        name: link.path.split("/").pop()!,
        type: "file",
        depth: 0,
        canDelete: false,
        fragment: link.fragment,
        line: link.line,
      });
  }
  let openingPath = "";
  async function requestOpen(entry: PreviewTarget, chooseApp = false) {
    if (derived.dirty || ui.saving) {
      ui.pending = { entry, associated: true };
      return;
    }
    if (openingPath === entry.path) return;
    openingPath = entry.path;
    try {
      await filesClient().openDocument(entry.path, {
        fragment: entry.fragment,
        line: entry.line,
        chooseApp,
      });
    } catch (error) {
      ui.failed = true;
      ui.status = String(error);
    } finally {
      if (openingPath === entry.path) openingPath = "";
    }
  }
  function requestPreview(entry: PreviewTarget) {
    if (hasDetachedPreview(entry)) {
      void filesClient().previewDocument(entry.path,{handler:"self",fragment:entry.fragment,line:entry.line})
        .catch(error=>{ if(alive){ui.failed=true;ui.status=String(error);} });
      return;
    }
    if (derived.dirty || ui.saving) {
      ui.pending = { entry };
      return;
    }
    void loadPreview(entry);
  }
  async function loadPreview(entry: PreviewTarget, preserveStatus = false) {
    previewController?.abort();
    previewController = new AbortController();
    const revision = ++requestRevision;
    const projectId = props.projectId;
    try {
      const response = await fetch(fileUrl("preview", { path: entry.path }), {
        signal: AbortSignal.any([controller.signal, previewController.signal]),
      });
      const result = (await response.json()) as FilePreview & {
        error?: string;
      };
      if (
        !alive ||
        revision !== requestRevision ||
        projectId !== props.projectId
      )
        return;
      if (!response.ok || result.error)
        throw new Error(result.error ?? `HTTP ${response.status}`);
      // A resource update may race with typing. Never replace a draft created
      // after the read began; its original revision remains the save boundary.
      if (derived.dirty) {
        previewRefreshPending = true;
        return;
      }
      ui.preview = result;
      ui.previewPath = entry.path;
      ui.draft = result.content ?? "";
      ui.editing = false;
      ui.wrap = props.config.previewWrap !== false;
      ui.mode =
        !entry.line &&
        (result.language === "markdown" || result.kind === "docx")
          ? "preview"
          : "source";
      ui.previewLocation = { fragment: entry.fragment, line: entry.line };
      if (!preserveStatus) {
        ui.status = "";
        ui.failed = false;
      }
    } catch (caught) {
      if (!alive || revision !== requestRevision) return;
      ui.failed = true;
      ui.status = text("previewFailed", { v1: String(caught instanceof Error ? caught.message : String(caught)) });
    }
  }
  function requestClosePreview() {
    if (derived.dirty || ui.saving) {
      ui.pending = {};
      return;
    }
    closePreview();
  }
  function closePreview() {
    requestRevision++;
    previewController?.abort();
    ui.preview = null;
    ui.editing = false;
    ui.draft = "";
    ui.status = "";
  }
  function cancelEdit() {
    if (ui.saving) return;
    ui.draft = ui.preview?.content ?? "";
    ui.editing = false;
  }
  function discardAndContinue() {
    if (ui.saving) return;
    const next = ui.pending;
    ui.pending = null;
    cancelEdit();
    if (next?.entry) {
      if (next.associated) void requestOpen(next.entry);
      else void loadPreview(next.entry);
    } else closePreview();
  }
  async function save() {
    if (!ui.preview || ui.saving) return;
    const target = ui.preview,
      path = ui.previewPath,
      content = ui.draft,
      projectId = props.projectId;
    ui.saving = true;
    ui.status = "";
    try {
      let response = await fetch(fileUrl("text"), {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          path,
          content,
          expectedRevision: target.revision,
        }),
        signal: controller.signal,
      });
      let result = (await response.json()) as {
        preview?: FilePreview;
        reloaded?: boolean;
        error?: string;
      };
      let mergedContent = content;
      if (
        !response.ok &&
        result.error?.includes("已被修改") &&
        target.kind === "text"
      ) {
        const latestResponse = await fetch(fileUrl("preview", { path }), {
            signal: controller.signal,
          }),
          latest = (await latestResponse.json()) as FilePreview;
        if (latestResponse.ok && latest.kind === "text" && !latest.truncated) {
          const merged = mergeText(
            target.content ?? "",
            content,
            latest.content ?? "",
          );
          if (merged !== undefined) {
            mergedContent = merged;
            response = await fetch(fileUrl("text"), {
              method: "PATCH",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                projectId,
                path,
                content: merged,
                expectedRevision: latest.revision,
              }),
              signal: controller.signal,
            });
            result = await response.json();
          }
        }
      }
      if (!alive || props.projectId !== projectId) return;
      if (!response.ok || !result.preview || result.error)
        throw new Error(result.error ?? `HTTP ${response.status}`);
      if (ui.preview === target) {
        ui.preview = result.preview;
        // Preserve edits made while the request was in flight.
        if (ui.draft === content) {
          ui.draft = result.preview.content ?? mergedContent;
          ui.editing = false;
        }
      }
      filesChanged(Boolean(result.reloaded));
      ui.failed = false;
      ui.status = text("fileSaved", { v1: String(result.preview.name) });
    } catch (caught) {
      if (alive) {
        ui.failed = true;
        ui.status = text("saveFailed", { v1: String(caught instanceof Error ? caught.message : String(caught)) });
      }
    } finally {
      if (alive) ui.saving = false;
    }
  }
  async function saveAs() {
    const target = ui.preview;
    if (!target || target.kind !== "text" || target.truncated || ui.saving)
      return;
    const content = ui.draft;
    ui.saving = true;
    try {
      const result = await filesClient().files.saveAs({
        name: target.name,
        content: new Blob([content], { type: target.mime }),
      }, {
        signal: controller.signal,
        onprogress: ({ progress, total }) => {
          if (!alive || !total) return;
          ui.failed = false;
          ui.status = text("fileSaveProgress", { percent: Math.min(100, Math.floor(progress * 100 / total)) });
        },
      });
      if (!alive) return;
      if (result.status !== "saved") { ui.status = ""; return; }
      const response = await fetch(fileUrl("preview", { path: result.path }), {
        signal: controller.signal,
      });
      const updated = await response.json();
      if (!response.ok)
        throw new Error(text("savedAsOpenFailed", { path: result.path }));
      ui.preview = updated;
      ui.previewPath = result.path;
      if (ui.draft === content) {
        ui.draft = updated.content ?? "";
        ui.editing = false;
      }
      filesChanged();
      ui.failed = false;
      ui.status = text("fileSavedAs", { path: result.path });
    } catch (error) {
      if (alive) {
        ui.failed = true;
        ui.status = text("saveFailed", { v1: error instanceof Error ? error.message : String(error) });
      }
    } finally {
      ui.saving = false;
    }
  }
  function filesChanged(reloaded = false) {
    ui.localRefresh++;
    props.onChanged?.(reloaded);
  }
  function openImage() {
    if (!ui.preview) return;
    props.onImage?.({
      src: derived.sourceUrl,
      downloadUrl: derived.downloadUrl,
      name: ui.preview.name,
      path: ui.previewPath,
      mimeType: ui.preview.mime,
      size: ui.preview.size,
    });
  }
  async function shareCurrentFile() {
    const file = ui.preview;
    if (!file || ui.saving || derived.dirty || ui.sharing) return;
    ui.sharing = true;
    ui.status = "";
    try {
      await filesClient().shareFile({
        origin: "project",
        path: ui.previewPath,
        name: file.name,
        mimeType: file.mime,
        size: file.size,
      });
      ui.failed = false;
    } catch (caught) {
      ui.status = text("shareFailed", { v1: String(caught instanceof Error ? caught.message : String(caught)) });
      ui.failed = true;
    } finally {
      ui.sharing = false;
    }
  }
  async function receiveFile(file: File) {
    if (derived.dirty || ui.workspaceDirty || ui.saving || ui.aiPending)
      throw new Error(text("pendingEdit"));
    receivingFile = true;
    // Resource notifications from the upload must not restore the previous file
    // over the incoming file's preview. Invalidate reads already in flight too.
    requestRevision++;
    try {
      const response = await fetch(
        fileUrl("upload", {
          name: file.name,
          mimeType: file.type || "application/octet-stream",
        }),
        {
          method: "POST",
          headers: { "Content-Type": "application/octet-stream" },
          body: file,
          signal: controller.signal,
        },
      );
      const result = await response.json();
      if (!response.ok || result.error)
        throw new Error(result.error || text("receiveFailed"));
      ui.failed = false;
      // A user may start editing while upload is in flight. Save the incoming copy
      // without navigating away from that work.
      if (!derived.dirty && !ui.workspaceDirty && !ui.saving && !ui.aiPending) {
        await loadPreview({
          path: result.relativePath,
          name: result.name,
          type: "file",
          depth: 0,
          canDelete: true,
        });
      }
      filesChanged();
      if (!ui.failed) ui.status = text("receivedAndSaved", { v1: String(result.relativePath) });
    } finally {
      receivingFile = false;
      if (previewRefreshPending) void refreshPreview();
    }
  }
  disposers.push(
    reaction(
      () => props.navigation?.revision,
      () => {
        const entry = props.navigation;
        if (entry?.type === "file")
          requestPreview({
            path: entry.path,
            type: entry.type,
            name: entry.path.split(/[\\/]/).pop() ?? entry.path,
            depth: 0,
            canDelete: false,
            fragment: entry.fragment,
            line: entry.line,
          });
      },
      { equals: compareStructural, fireImmediately: true },
    ),
  );
  async function refreshPreview() {
    if (receivingFile) {
      previewRefreshPending = true;
      return;
    }
    if (!ui.preview || derived.dirty) return;
    previewRefreshPending = false;
    // Background file refreshes must not erase a running operation or its result.
    await loadPreview(
      {
        path: ui.previewPath,
        type: "file",
        name: ui.preview.name,
        depth: 0,
        canDelete: false,
      },
      true,
    );
  }
  disposers.push(
    reaction(
      () => props.refreshKey,
      () => {
        previewRefreshPending = true;
        void refreshPreview();
      },
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => derived.dirty,
      (value) => {
        if (!value && previewRefreshPending) void refreshPreview();
      },
      { equals: compareStructural },
    ),
  );
  let polishController: AbortController | undefined;
  function readContext() {
    return {
      path: ui.previewPath,
      draft: ui.draft,
      revision: ui.preview?.revision,
      dirty: derived.dirty,
    };
  }
  disposers.push(
    reaction(
      () => [ui.draft, ui.previewPath],
      () => {
        void filesClient().updateContext(readContext());
      },
      { equals: compareStructural },
    ),
  );
  async function askAnalysis() {
    let origin: Awaited<ReturnType<FilesClient["captureAgent"]>> | undefined;
    try {
      origin = await filesClient().captureAgent(readContext());
      const result = await origin.reply(
        "分析当前选中的文件，结合引用的草稿与文件内容说明。",
      );
      ui.agentRequestId = String(result._meta?.["pinory/requestId"] ?? "");
      ui.status = text("analyzing");
      ui.failed = false;
      workChanged(
        (await filesClient().readWork(ui.agentRequestId)) as Record<
          string,
          unknown
        >,
      );
    } catch (error) {
      ui.status = String(error);
      ui.failed = true;
    } finally {
      await origin?.release().catch(() => {});
    }
  }
  async function polish() {
    if (!ui.preview?.revision || ui.aiPending) return;
    ui.aiPending = true;
    const sourceDraft = ui.draft,
      sourceRevision = ui.preview.revision,
      path = ui.previewPath;
    polishController = new AbortController();
    ui.candidate = { text: "", sourceRevision, path, sourceDraft };
    try {
      ui.candidate = {
        ...(await filesClient().call<{
          text: string;
        }>(
          "files.polish",
          { text: sourceDraft },
          {
            signal: AbortSignal.any([
              polishController.signal,
              controller.signal,
            ]),
            onprogress: (value) => {
              if (ui.candidate && value.message)
                ui.candidate.text = value.message;
            },
          },
        )),
        sourceRevision,
        path,
        sourceDraft,
      };
      ui.status = text("candidateReady");
      ui.failed = false;
    } catch (error) {
      ui.candidate = null;
      ui.status = polishController?.signal.aborted
        ? text("generationCancelled")
        : String(error);
      ui.failed = !polishController?.signal.aborted;
    } finally {
      ui.aiPending = false;
    }
  }
  async function applyCandidate() {
    const proposal = ui.candidate;
    if (!proposal || ui.aiPending || proposal.path !== ui.previewPath) return;
    if (proposal.sourceDraft !== ui.draft) {
      ui.status = text("candidateNeedsMerge");
      ui.failed = true;
      return;
    }
    ui.saving = true;
    try {
      const saved = await filesClient().call<FilePreview>("files.write", {
        path: proposal.path,
        content: proposal.text,
        expectedRevision: proposal.sourceRevision,
      });
      ui.preview = saved;
      ui.draft = saved.content ?? "";
      ui.candidate = null;
      ui.editing = false;
      filesChanged();
    } catch (error) {
      ui.status = String(error);
      ui.failed = true;
    } finally {
      ui.saving = false;
    }
  }
  async function navigate(args: Record<string, unknown>) {
    if (
      typeof args.path !== "string" ||
      !["file", "folder"].includes(String(args.type))
    )
      throw new Error("Invalid navigation target");
    if (derived.dirty || ui.saving)
      throw new Error(text("navigationBlocked"));
    if (args.type === "file") {
      await loadPreview({
        path: args.path,
        type: "file",
        name: args.path.split("/").pop() ?? args.path,
        depth: 0,
        canDelete: false,
        fragment: typeof args.fragment === "string" ? args.fragment : undefined,
        line: typeof args.line === "number" ? args.line : undefined,
      });
      if (ui.previewPath !== args.path || ui.failed)
        throw new Error(ui.status || "File unavailable");
    } else {
      if (!ui.workspace) throw new Error("Directory view unavailable");
      await ui.workspace.navigate(args.path);
      closePreview();
    }
    await afterAppLayout();
    return { status: "applied", ...readContext() };
  }
  function workChanged(work: Record<string, unknown>) {
    if (work.id !== ui.agentRequestId) return;
    if (work.status === "completed")
      ui.status = text("analysisCompleted");
    else if (work.status === "failed") {
      ui.status = String(work.error ?? text("analysisFailed"));
      ui.failed = true;
    } else if (work.status === "cancelled") ui.status = text("analysisCancelled");
  }
  async function refresh() {
    await Promise.all([ui.workspace?.refresh(), refreshPreview()]);
    return { status: "applied", ...readContext() };
  }

  disposers.push(() => {
    alive = false;
    clearTimeout(versionTimer);
    controller.abort();
  });
  const refs = {
    workspace: (element: NonNullable<typeof ui.workspace> | null) => {
      ui.workspace = element;
    },
  };
  return {
    api: { navigate, readContext, workChanged, refresh, receiveFile },
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <section
          aria-label={text("filesApp")}
          className={appClasses("native-file-app", {
            "has-preview": Boolean(ui.preview),
            "drag-active": ui.dragDepth > 0,
          })}
          onDragEnter={(event) => {
            (() => {
              handleDragEnter(event as unknown as DragEvent);
            })();
          }}
          onDragOver={(event) => {
            (() => {
              handleDragOver(event as unknown as DragEvent);
            })();
          }}
          onDragLeave={(event) => {
            (() => {
              handleDragLeave(event as unknown as DragEvent);
            })();
          }}
          onDrop={(event) => {
            (() => {
              void handleDrop(event as unknown as DragEvent);
            })();
          }}
        >
          {ui.sourcePath !== null && <FileSourcesPanel initialPath={ui.sourcePath} initialConnect={ui.sourceConnect} onClose={() => { ui.sourcePath = null;ui.sourceConnect=false; }} />}
          <FileWorkspace
            onManageSources={path => {ui.sourceConnect=false; ui.sourcePath = path ?? '.'; }}
            onConnectServer={()=>{ui.sourceConnect=true;ui.sourcePath='.';}}
            ref={refs.workspace}
            projectId={props.projectId}
            projectPath={props.projectPath}
            refreshKey={ui.localRefresh + props.refreshKey}
            sourcesRevision={props.sourcesRevision}
            initialPath={props.navigation?.path}
            initialType={props.navigation?.type}
            navigationKey={props.navigation?.revision}
            defaultShowHidden={props.config.showHiddenFiles === true}
            onChanged={filesChanged}
            onUploadStatus={setUploadStatus}
            onClose={() => {
              (() => {
                props.onClose?.();
              })();
            }}
            onPreview={(event) => {
              (() => {
                requestPreview(event);
              })();
            }}
            onOpen={(event) => {
              (() => {
                void requestOpen(event);
              })();
            }}
            onReference={(event) => {
              (() => {
                props.onReference?.(event);
              })();
            }}
            onDirty={(event) => {
              (() => {
                ui.workspaceDirty = event;
              })();
            }}
          />
          {ui.preview ? (
            <FilePreviewPanel
              preview={ui.preview}
              projectPath={props.projectPath}
              location={ui.previewLocation}
              draft={ui.draft}
              mode={ui.mode}
              wrap={ui.wrap}
              editing={ui.editing}
              saving={ui.saving}
              sharing={ui.sharing}
              sourceUrl={derived.sourceUrl}
              downloadUrl={derived.downloadUrl}
              active={props.active}
              onCancel={cancelEdit}
              onSave={save}
              onClose={requestClosePreview}
              onImage={openImage}
              onUpdateDraft={(event) => {
                (() => {
                  ui.draft = event;
                })();
              }}
              onUpdateMode={(event) => {
                (() => {
                  ui.mode = event;
                })();
              }}
              onUpdateWrap={(event) => {
                (() => {
                  ui.wrap = event;
                })();
              }}
              onEdit={() => {
                (() => {
                  ui.editing = true;
                  ui.mode = "source";
                })();
              }}
              onSaveAs={() => {
                (() => {
                  void saveAs();
                })();
              }}
              onShareOriginal={() => {
                (() => {
                  ui.sourcePath = ui.preview!.path;
                })();
              }}
              onOpenWith={() => {
                (() => {
                  void requestOpen(
                    {
                      path: ui.previewPath,
                      type: "file",
                      name: ui.preview!.name,
                      depth: 0,
                      canDelete: false,
                    },
                    true,
                  );
                })();
              }}
              onShare={() => {
                (() => {
                  void shareCurrentFile();
                })();
              }}
              onLink={(event) => {
                (() => {
                  void openPreviewLink(event);
                })();
              }}
            />
          ) : null}
          {ui.preview ? (
            <div className={appClasses("files-ai-actions")}>
              <button
                type="button"
                disabled={ui.aiPending}
                onClick={() => {
                  (() => {
                    askAnalysis();
                  })();
                }}
              >
                {text("analyze")}
              </button>
              {ui.preview.kind === "text" ? (
                <button
                  type="button"
                  disabled={ui.aiPending}
                  onClick={() => {
                    (() => {
                      polish();
                    })();
                  }}
                >
                  {ui.aiPending ? text("polishing") : text("polish")}
                </button>
              ) : null}
              {ui.aiPending ? (
                <button
                  type="button"
                  onClick={() => {
                    (() => {
                      polishController?.abort();
                    })();
                  }}
                >
                  {text("cancelGeneration")}
                </button>
              ) : null}
              {ui.candidate ? (
                <button
                  type="button"
                  disabled={ui.saving || ui.aiPending}
                  onClick={() => {
                    (() => {
                      applyCandidate();
                    })();
                  }}
                >
                  {text("applyCandidate")}
                </button>
              ) : null}
              {ui.candidate ? (
                <button
                  type="button"
                  onClick={() => {
                    (() => {
                      ui.candidate = null;
                    })();
                  }}
                >
                  {text("discardCandidate")}
                </button>
              ) : null}
            </div>
          ) : null}
          {ui.candidate ? (
            <pre className={appClasses("files-ai-candidate")}>
              {ui.candidate.text}
            </pre>
          ) : null}
          {ui.dragDepth > 0 ? (
            <div
              aria-hidden="true"
              className={appClasses("files-upload-target")}
            >
              <strong>
                {ui.workspace?.canUpload
                  ? text("dropToUpload")
                  : text("uploadUnavailable")}
              </strong>
              <span>{ui.workspace?.currentPath || props.projectPath}</span>
            </div>
          ) : null}
          {ui.status ? (
            <p
              role="status"
              className={appClasses("native-file-status", { error: ui.failed })}
            >
              {ui.status}
            </p>
          ) : null}
          {ui.pending ? (
            <div className={appClasses("file-operation-backdrop")}>
              <section
                role="alertdialog"
                aria-label={text("unsavedChanges")}
                className={appClasses("file-operation-dialog")}
              >
                <header>
                  <strong>{text("unsavedChanges")}</strong>
                </header>
                <p>{text("unsavedChangesHint")}</p>
                <footer>
                  <button
                    type="button"
                    onClick={() => {
                      (() => {
                        ui.pending = null;
                      })();
                    }}
                  >
                    {text("returnToEditing")}
                  </button>
                  <button
                    type="button"
                    disabled={ui.saving}
                    onClick={() => {
                      (() => {
                        discardAndContinue();
                      })();
                    }}
                  >
                    {text("discardChanges")}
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
export type FilesHandle = ReturnType<typeof createFilesController>["api"];
import { hasDetachedPreview } from "./detached-preview";
