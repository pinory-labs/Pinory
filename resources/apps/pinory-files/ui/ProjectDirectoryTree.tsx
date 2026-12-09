import { text } from "./language";
import {
compareStructural,
observable,
reaction
} from "mobx";
import { Observer } from "mobx-react-lite";
import { useImperativeHandle,type Ref } from "react";
import {
appClasses,
useAppController
} from "../../../extension-runtime/react-controller";
import { fetchProjectDirectory,normalizeProjectPath } from "./file-api";
import type { ProjectDirectoryPage,ProjectFile } from "./types";
type TreeRow =
  | {
      kind: "entry";
      key: string;
      depth: number;
      entry: ProjectFile;
    }
  | {
      kind: "more";
      key: string;
      depth: number;
      parentPath: string;
    };
type Props = {
  projectId: string;
  refreshKey?: number;
  showHidden?: boolean;
  foldersOnly?: boolean;
  compact?: boolean;
  selectedPath?: string;
  rootPath?: string;
} & {
  onActivate?: (...args: [entry: ProjectFile]) => void;
  onPreview?: (...args: [entry: ProjectFile]) => void;
  onReference?: (...args: [entry: ProjectFile]) => void;
  onOpenWorkspace?: (...args: [entry: ProjectFile]) => void;
  ref?: Ref<ProjectDirectoryTreeHandle>;
};
export default function ProjectDirectoryTree(input: Props) {
  const controller = useAppController(createProjectDirectoryTreeController, {
    ...{
      refreshKey: 0,
      showHidden: false,
      foldersOnly: false,
      compact: false,
      selectedPath: "",
      rootPath: ".",
    },
    ...input,
  });
  useImperativeHandle(
    input.ref,
    () => controller?.api as ProjectDirectoryTreeHandle,
    [controller],
  );
  return controller && <Observer>{controller.render}</Observer>;
}
function createProjectDirectoryTreeController(
  props: Props &
    Required<
      Pick<
        Props,
        | "refreshKey"
        | "showHidden"
        | "foldersOnly"
        | "compact"
        | "selectedPath"
        | "rootPath"
      >
    >,
) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      pages: {} as Record<string, ProjectDirectoryPage>,
      expanded: new Set<string>(),
      loadingPaths: new Set<string>(),
      loadingRoot: false,
      rootError: "",
    },
    {},
  );
  const derived = observable({
    get rows() {
      return flattenRows(props.rootPath, 0);
    },
  });
  let treeRequestSeq = 0;
  disposers.push(
    reaction(
      () => props.rootPath,
      () => void reset(),
      { equals: compareStructural },
    ),
  );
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
      () => void refreshLoaded(),
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => props.showHidden,
      () => void reset(),
      { equals: compareStructural },
    ),
  );
  disposers.push(
    reaction(
      () => props.selectedPath,
      () => void revealSelectedPath(),
      { equals: compareStructural },
    ),
  );
  async function reset() {
    treeRequestSeq += 1;
    ui.pages = {};
    ui.expanded = new Set();
    await refresh();
    await revealSelectedPath();
  }
  async function refresh() {
    const requestId = ++treeRequestSeq;
    const projectId = props.projectId;
    ui.loadingRoot = true;
    ui.rootError = "";
    try {
      const page = await fetchPage(props.rootPath, undefined, projectId);
      if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
      ui.pages = { [props.rootPath]: page };
    } catch (error) {
      if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
      ui.rootError = error instanceof Error ? error.message : String(error);
    } finally {
      if (requestId === treeRequestSeq) ui.loadingRoot = false;
    }
  }
  async function refreshLoaded() {
    const paths = Object.keys(ui.pages).filter(path => path === props.rootPath || ui.expanded.has(path));
    if (paths.length === 0) return refresh();
    const requestId = ++treeRequestSeq;
    const projectId = props.projectId;
    const refreshed = await Promise.all(
      paths.map(async (path) => {
        try {
          return [path, await fetchPage(path, undefined, projectId)] as const;
        } catch (error) {
          if (path === props.rootPath)
            ui.rootError =
              error instanceof Error ? error.message : String(error);
          return null;
        }
      }),
    );
    if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    const available = refreshed.filter(
      (item): item is NonNullable<typeof item> => item !== null,
    );
    if (available.some(([path]) => path === props.rootPath)) ui.rootError = "";
    ui.pages = Object.fromEntries(available);
  }
  async function fetchPage(
    path: string,
    cursor?: string,
    projectId = props.projectId,
  ) {
    return fetchProjectDirectory({
      projectId,
      path,
      cursor,
      limit: props.compact ? 200 : 300,
      showHidden: props.showHidden,
      foldersOnly: props.foldersOnly,
    });
  }
  async function toggleDirectory(entry: ProjectFile) {
    if (entry.type !== "folder") return;
    const next = new Set(ui.expanded);
    if (next.has(entry.path)) {
      next.delete(entry.path);
      ui.expanded = next;
      return;
    }
    next.add(entry.path);
    ui.expanded = next;
    if (!ui.pages[entry.path]) await loadPath(entry.path);
  }
  async function loadPath(path: string) {
    const requestId = treeRequestSeq;
    const projectId = props.projectId;
    const loading = new Set(ui.loadingPaths);
    loading.add(path);
    ui.loadingPaths = loading;
    try {
      const page = await fetchPage(path, undefined, projectId);
      if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
      ui.pages = { ...ui.pages, [path]: page };
    } catch {
      if (requestId === treeRequestSeq && projectId === props.projectId) {
        const next = new Set(ui.expanded);
        next.delete(path);
        ui.expanded = next;
      }
    } finally {
      const next = new Set(ui.loadingPaths);
      next.delete(path);
      ui.loadingPaths = next;
    }
  }
  async function loadMore(path: string) {
    const page = ui.pages[path];
    if (!page?.nextCursor) return;
    const requestId = treeRequestSeq;
    const projectId = props.projectId;
    const cursor = page.nextCursor;
    try {
    const next = await fetchPage(path, cursor, projectId);
    if (
      requestId !== treeRequestSeq ||
      projectId !== props.projectId ||
      ui.pages[path]?.nextCursor !== cursor
    )
      return;
    ui.pages = {
      ...ui.pages,
      [path]: { ...next, entries: [...page.entries, ...next.entries] },
    };
    } catch (cause) {
      if (requestId === treeRequestSeq && projectId === props.projectId)
        ui.rootError = cause instanceof Error ? cause.message : String(cause);
    }
  }
  async function revealSelectedPath() {
    if (!props.foldersOnly) return;
    const selectedPath = normalizeProjectPath(props.selectedPath);
    if (!selectedPath || !ui.pages[props.rootPath]) return;
    const requestId = ++treeRequestSeq;
    const projectId = props.projectId;
    const nextPages = { ...ui.pages };
    const nextExpanded = new Set(ui.expanded);
    let parentPath = normalizeProjectPath(props.rootPath);
    const relative =
      parentPath !== "." && selectedPath.startsWith(parentPath + "/")
        ? selectedPath.slice(parentPath.length + 1)
        : parentPath !== "."
          ? ""
          : selectedPath;
    for (const part of relative.split("/").filter(Boolean)) {
      const childPath = parentPath === "." ? part : parentPath.replace(/\/$/, "") + "/" + part;
      const parentPage = nextPages[parentPath];
      const child = parentPage?.entries.find(
        (entry) => entry.path === childPath && entry.type === "folder",
      );
      if (!child) return;
      nextExpanded.add(childPath);
      if (!nextPages[childPath]) {
        try {
          nextPages[childPath] = await fetchPage(
            childPath,
            undefined,
            projectId,
          );
        } catch {
          return;
        }
        if (requestId !== treeRequestSeq || projectId !== props.projectId)
          return;
      }
      parentPath = childPath;
    }
    if (requestId !== treeRequestSeq || projectId !== props.projectId) return;
    ui.pages = nextPages;
    ui.expanded = nextExpanded;
  }
  function flattenRows(path: string, depth: number): TreeRow[] {
    const page = ui.pages[path];
    if (!page) return [];
    const result: TreeRow[] = [];
    for (const entry of page.entries) {
      if (!props.foldersOnly || entry.type === "folder") {
        result.push({ kind: "entry", key: entry.path, depth, entry });
      }
      if (entry.type === "folder" && ui.expanded.has(entry.path)) {
        result.push(...flattenRows(entry.path, depth + 1));
      }
    }
    if (page.nextCursor)
      result.push({
        kind: "more",
        key: `${path}:more:${page.nextCursor}`,
        depth,
        parentPath: path,
      });
    return result;
  }
  function activate(entry: ProjectFile) {
    props.onActivate?.(entry);
    if (entry.type === "file" || entry.type === "symlink")
      props.onPreview?.(entry);
  }
  function openEntry(entry: ProjectFile) {
    if (entry.type === "folder") void toggleDirectory(entry);
    else props.onPreview?.(entry);
  }
  mounts.push(async () => {
    await refresh();
    await revealSelectedPath();
  });

  return {
    api: { refresh },
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <div
          className={appClasses("project-directory-tree", {
            compact: props.compact,
          })}
        >
          {ui.loadingRoot ? (
            <div className={appClasses("project-tree-status")}>
              {text("loadingList")}
            </div>
          ) : ui.rootError ? (
            <div className={appClasses("project-tree-status error")}>
              {ui.rootError}
            </div>
          ) : (
            <>
              {(derived.rows ?? []).map((row) => (
                <div
                  key={row.key}
                  style={{ paddingLeft: 6 + row.depth * 14 + "px" }}
                  className={appClasses("project-tree-row", {
                    selected:
                      row.kind === "entry" &&
                      props.selectedPath === row.entry.path,
                    folder: row.kind === "entry" && row.entry.type === "folder",
                  })}
                >
                  {row.kind === "entry" && row.entry ? (
                    <>
                      <button
                        type="button"
                        disabled={row.entry.type !== "folder"}
                        aria-label={
                          ui.expanded.has(row.entry.path)
                            ? text("collapseFolder")
                            : text("expandFolder")
                        }
                        className={appClasses("project-tree-disclosure")}
                        onClick={(event) => {
                          (() => {
                            event.stopPropagation();
                            void toggleDirectory(row.entry);
                          })();
                        }}
                      >
                        {row.entry.type === "folder" ? (
                          <svg
                            viewBox="0 0 12 12"
                            aria-hidden="true"
                            className={appClasses({
                              open: ui.expanded.has(row.entry.path),
                            })}
                          >
                            <path d="m4 2.5 4 3.5-4 3.5" />
                          </svg>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className={appClasses("project-tree-entry")}
                        onClick={() => {
                          (() => {
                            activate(row.entry);
                          })();
                        }}
                        onDoubleClick={() => {
                          (() => {
                            openEntry(row.entry);
                          })();
                        }}
                      >
                        {row.entry.type === "folder" ? (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M3 7.5A2.5 2.5 0 0 1 5.5 5h4l2 2h7A2.5 2.5 0 0 1 21 9.5v7A2.5 2.5 0 0 1 18.5 19h-13A2.5 2.5 0 0 1 3 16.5v-9Z" />
                          </svg>
                        ) : row.entry.type === "symlink" ? (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
                            <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
                          </svg>
                        ) : (
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 3h8l4 4v14H6V3Z" />
                            <path d="M14 3v5h5" />
                          </svg>
                        )}
                        <span>{row.entry.name}</span>
                      </button>
                      {props.compact && !props.foldersOnly ? (
                        <div className={appClasses("project-tree-actions")}>
                          {row.entry.type === "folder" ? (
                            <button
                              type="button"
                              title={text("openInFiles")}
                              aria-label={text("openInFiles")}
                              className={appClasses("project-tree-action")}
                              onClick={(event) => {
                                (() => {
                                  event.stopPropagation();
                                  props.onOpenWorkspace?.(row.entry);
                                })();
                              }}
                            >
                              <svg viewBox="0 0 24 24" aria-hidden="true">
                                <path d="M4 5h16v14H4z" />
                                <path d="M9 5v14" />
                              </svg>
                            </button>
                          ) : null}
                          <button
                            type="button"
                            title={text("reference")}
                            aria-label={text("reference")}
                            className={appClasses("project-tree-action")}
                            onClick={(event) => {
                              (() => {
                                event.stopPropagation();
                                props.onReference?.(row.entry);
                              })();
                            }}
                          >
                            <svg viewBox="0 0 24 24" aria-hidden="true">
                              <path d="M10 13a5 5 0 0 0 7.1 0l2.1-2.1a5 5 0 0 0-7.1-7.1L11 4.9" />
                              <path d="M14 11a5 5 0 0 0-7.1 0l-2.1 2.1a5 5 0 0 0 7.1 7.1L13 19.1" />
                            </svg>
                          </button>
                        </div>
                      ) : null}
                    </>
                  ) : row.kind === "more" ? (
                    <button
                      type="button"
                      className={appClasses("project-tree-more")}
                      onClick={() => {
                        (() => {
                          void loadMore(row.parentPath);
                        })();
                      }}
                    >
                      {text("loadMore")}
                    </button>
                  ) : null}
                </div>
              ))}
              {derived.rows.length === 0 && !props.foldersOnly ? (
                <div className={appClasses("project-tree-status")}>
                  {text("emptyFolder")}
                </div>
              ) : null}
            </>
          )}
        </div>
      </>
    ),
  };
}
export type ProjectDirectoryTreeHandle = ReturnType<
  typeof createProjectDirectoryTreeController
>["api"];
