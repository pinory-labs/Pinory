import { text } from "./language";
import {
compareStructural,
observable,
observableRef,
reaction,
runInAction
} from "mobx";
import { Observer } from "mobx-react-lite";
import { resolveFileLink } from "../../../extension-runtime/file-links";
import { renderFileMarkdown } from "../../../extension-runtime/file-markdown";
import { svgImageMimeType } from "../../../extension-runtime/browser-image-formats";
import {
afterAppLayout,
appClasses,
useAppController,
} from "../../../extension-runtime/react-controller";
import {
fileImagePreviewMaxBytes,
fileImagePreviewMaxPixels,
fileImagePreviewMaxSide,
} from "../shared/file-preview-policy";
import { fileUrl } from "./client";
import "./FilePreviewPanel.css";
import type { FilePreview } from "./types";

type Props = {
  preview: FilePreview;
  projectPath: string;
  location?: {
    fragment?: string;
    line?: number;
  };
  draft: string;
  editing: boolean;
  saving: boolean;
  sharing?: boolean;
  mode: "preview" | "source";
  wrap: boolean;
  sourceUrl: string;
  downloadUrl: string;
  active?: boolean;
} & {
  onUpdateDraft?: (...args: [value: string]) => void;
  onUpdateMode?: (...args: [value: "preview" | "source"]) => void;
  onUpdateWrap?: (...args: [value: boolean]) => void;
  onEdit?: (...args: []) => void;
  onSave?: (...args: []) => void;
  onSaveAs?: (...args: []) => void;
  onOpenWith?: (...args: []) => void;
  onShareOriginal?: (...args: []) => void;
  onCancel?: (...args: []) => void;
  onClose?: (...args: []) => void;
  onImage?: (...args: []) => void;
  onShare?: (...args: []) => void;
  onLink?: (...args: [href: string]) => void;
};
export default function FilePreviewPanel(input: Props) {
  const controller = useAppController(createFilePreviewPanelController, {
    ...{ active: true },
    ...input,
  });

  return controller && <Observer>{controller.render}</Observer>;
}
function createFilePreviewPanelController(
  props: Props & Required<Pick<Props, "active">>,
) {
  const mounts: Array<() => unknown> = [],
    disposers: Array<() => void> = [];
  const ui = observable(
    {
      moreMenu: undefined as HTMLDetailsElement | undefined,
      previewContent: undefined as HTMLElement | undefined,
      failedImage: undefined as string | undefined,
    },
    { moreMenu: observableRef, previewContent: observableRef },
  );
  const derived = observable({
    get markdownHtml() {
      return renderFileMarkdown(props.preview.content ?? "", {
        projectPath: props.projectPath,
        documentPath: props.preview.path,
        fileUrl: (path) => fileUrl("download", { path, inline: "1" }),
      });
    },
    get isMarkdown() {
      return (
        props.preview.kind === "text" && props.preview.language === "markdown"
      );
    },
    get isHtml() {
      return props.preview.kind === "text" && props.preview.language === "html";
    },
    get canEdit() {
      return (
        props.preview.kind === "text" &&
        !props.preview.truncated &&
        props.preview.canWrite !== false
      );
    },
    get imageKey() {
      return `${props.sourceUrl}\n${props.preview.revision ?? ""}`;
    },
    get imageFailed(): boolean {
      return ui.failedImage === derived.imageKey;
    },
    get imageUnavailable(): boolean {
      const { preview } = props;
      if (preview.kind !== "image") return false;
      if (derived.imageFailed || preview.imagePreviewBlocked) return true;
      if (preview.mime === svgImageMimeType) return false;
      return preview.size > fileImagePreviewMaxBytes || !preview.width || !preview.height ||
        preview.width * preview.height > fileImagePreviewMaxPixels ||
        Math.max(preview.width, preview.height) > fileImagePreviewMaxSide;
    },
    get meta() {
      const { preview } = props;
      const size =
        preview.size < 1024
          ? `${preview.size} B`
          : preview.size < 1024 * 1024
            ? `${Math.round(preview.size / 1024)} KB`
            : `${(preview.size / 1024 / 1024).toFixed(1)} MB`;
      return [
        preview.kind === "image" && preview.width && preview.height
          ? `${preview.width} × ${preview.height}`
          : preview.language,
        preview.kind === "text"
          ? text("lineCount", { v1: String((preview.content ?? "").split(/\r?\n/).length) })
          : "",
        size,
        preview.truncated ? text("truncated") : "",
      ]
        .filter(Boolean)
        .join(" · ");
    },
  });
  function closeMenu(focus = false) {
    if (!ui.moreMenu?.open) return;
    ui.moreMenu.open = false;
    if (focus) ui.moreMenu.querySelector<HTMLElement>("summary")?.focus();
  }
  function menuAction(event: MouseEvent) {
    const action = (event.target as Element).closest("button,a");
    if (action && !action.matches(":disabled")) closeMenu();
  }
  function outsideMenu(event: PointerEvent) {
    if (event.target instanceof Node && !ui.moreMenu?.contains(event.target))
      closeMenu();
  }
  disposers.push(
    reaction(
      () => [props.preview.path, props.location, props.mode, props.editing],
      async () => {
        await afterAppLayout();
        const container = ui.previewContent;
        if (!container || props.editing) return;
        if (props.location?.fragment && !props.location.line) {
          [...container.querySelectorAll<HTMLElement>("[id]")]
            .find((item) => item.id === props.location?.fragment)
            ?.scrollIntoView({ block: "start" });
        } else if (props.location?.line && props.mode === "source") {
          const text = container.querySelector("pre")?.firstChild;
          if (!text || text.nodeType !== Node.TEXT_NODE) return;
          const content = text.textContent ?? "";
          let offset = 0,
            line = 1;
          for (const match of content.matchAll(/\r?\n/g)) {
            if (line++ >= props.location.line) break;
            offset = match.index! + match[0].length;
          }
          const range = document.createRange();
          range.setStart(text, offset);
          range.setEnd(text, Math.min(offset + 1, content.length));
          container.scrollTop +=
            range.getBoundingClientRect().top -
            container.getBoundingClientRect().top -
            8;
        }
      },
      { equals: compareStructural, fireImmediately: true },
    ),
  );
  function clickMarkdown(event: MouseEvent) {
    const anchor = (event.target as Element)?.closest<HTMLAnchorElement>(
      "a[data-file-link]",
    );
    if (!anchor) return;
    event.preventDefault();
    const href = anchor.dataset.fileLink!,
      link = resolveFileLink(href, props.projectPath, props.preview.path);
    if (link.kind === "anchor") {
      const container = event.currentTarget as HTMLElement;
      [...container.querySelectorAll<HTMLElement>("[id]")]
        .find((item) => item.id === link.fragment)
        ?.scrollIntoView({ block: "start" });
    } else props.onLink?.(href);
  }
  mounts.push(() => document.addEventListener("pointerdown", outsideMenu));
  disposers.push(() =>
    document.removeEventListener("pointerdown", outsideMenu),
  );
  const refs = {
    moreMenu: (element: NonNullable<typeof ui.moreMenu> | null) => {
      ui.moreMenu = element ?? undefined;
    },
    previewContent: (element: NonNullable<typeof ui.previewContent> | null) => {
      ui.previewContent = element ?? undefined;
    },
  };
  return {
    api: {},
    mount() {
      for (const start of mounts) start();
    },
    dispose() {
      for (const stop of disposers.splice(0).reverse()) stop();
    },
    render: () => (
      <>
        <div className={appClasses("right-panel-preview file-preview-panel")}>
          <div className={appClasses("right-panel-preview-head")}>
            <span className={appClasses("preview-title")}>
              <strong>{props.preview.name}</strong>
              <em title={props.preview.path}>{props.preview.path}</em>
            </span>
            <span className={appClasses("preview-meta")}>{derived.meta}</span>
            <div
              role="group"
              aria-label={text("previewActions")}
              className={appClasses("preview-actions")}
            >
              <details
                ref={refs.moreMenu}
                className={appClasses("preview-more")}
                onKeyDown={(event) => {
                  (() => {
                    event.preventDefault();
                    event.stopPropagation();
                    closeMenu(true);
                  })();
                }}
              >
                <summary aria-label={text("moreFileActions")} title={text("moreFileActions")}>
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
                  </svg>
                </summary>
                <div
                  aria-label={text("fileActions")}
                  onClick={(event) => {
                    (() => {
                      menuAction(event as unknown as MouseEvent);
                    })();
                  }}
                >
                  <button
                    type="button"
                    disabled={
                      props.saving ||
                      (props.editing &&
                        props.draft !== (props.preview.content ?? ""))
                    }
                    onClick={() => {
                      (() => {
                        props.onOpenWith?.();
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M14 3h7v7M21 3 10 14M10 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" />
                    </svg>
                    <span>{text("openWith")}</span>
                  </button>
                  {derived.canEdit ? (
                    <button
                      type="button"
                      disabled={props.saving}
                      onClick={() => {
                        (() => {
                          props.onSaveAs?.();
                        })();
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12l4 4v12a2 2 0 0 1-2 2ZM7 3v6h10V3M7 21v-8h10v8" />
                      </svg>
                      <span>{text("saveAs")}</span>
                    </button>
                  ) : null}
                  <button
                    type="button"
                    disabled={props.saving}
                    onClick={() => {
                      (() => {
                        props.onShareOriginal?.();
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m9 15 6-6M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0M16 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0" />
                    </svg>
                    <span>{text("shareOriginal")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={
                      props.sharing ||
                      props.saving ||
                      (props.editing &&
                        props.draft !== (props.preview.content ?? ""))
                    }
                    onClick={() => {
                      (() => {
                        props.onShare?.();
                      })();
                    }}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 16V3m-4 4 4-4 4 4M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6" />
                    </svg>
                    <span>{text("sendCopy")}</span>
                  </button>
                  <a href={props.downloadUrl} download={props.preview.name}>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M12 3v12m-4-4 4 4 4-4M5 17v4h14v-4" />
                    </svg>
                    <span>{text("downloadFile")}</span>
                  </a>
                </div>
              </details>
              {derived.canEdit ? (
                <>
                  {!props.editing ? (
                    <button
                      type="button"
                      title={text("editText")}
                      onClick={() => {
                        (() => {
                          props.onEdit?.();
                        })();
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M12 20h9" />
                        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
                      </svg>
                    </button>
                  ) : (
                    <button
                      type="button"
                      title={text("save")}
                      disabled={props.saving}
                      onClick={() => {
                        (() => {
                          props.onSave?.();
                        })();
                      }}
                    >
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M20 6 9 17l-5-5" />
                      </svg>
                    </button>
                  )}
                </>
              ) : null}
              {props.editing ? (
                <button
                  type="button"
                  title={text("cancelEdit")}
                  disabled={props.saving}
                  onClick={() => {
                    (() => {
                      props.onCancel?.();
                    })();
                  }}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M18 6 6 18M6 6l12 12" />
                  </svg>
                </button>
              ) : null}
              {props.preview.kind === "text" &&
              !derived.isMarkdown &&
              !derived.isHtml ? (
                <button
                  type="button"
                  title={props.wrap ? text("disableWrap") : text("enableWrap")}
                  onClick={() => {
                    (() => {
                      props.onUpdateWrap?.(!props.wrap);
                    })();
                  }}
                >
                  <span>{props.wrap ? text("wrap") : text("noWrap")}</span>
                </button>
              ) : null}
              {derived.isMarkdown ||
              derived.isHtml ||
              props.preview.kind === "docx" ? (
                <button
                  type="button"
                  title={props.mode === "preview" ? text("showSource") : text("showPreview")}
                  aria-label={
                    props.mode === "preview" ? text("showSource") : text("showPreview")
                  }
                  className={appClasses("preview-mode-toggle")}
                  onClick={() => {
                    (() => {
                      props.onUpdateMode?.(
                        props.mode === "preview" ? "source" : "preview",
                      );
                    })();
                  }}
                >
                  {props.mode === "preview" ? (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="m16 18 6-6-6-6" />
                      <path d="m8 6-6 6 6 6" />
                    </svg>
                  ) : (
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                  <span>{props.mode === "preview" ? text("source") : text("preview")}</span>
                </button>
              ) : null}
              <button
                type="button"
                title={text("closePreview")}
                onClick={() => {
                  (() => {
                    props.onClose?.();
                  })();
                }}
              >
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>
          </div>
          <div
            ref={refs.previewContent}
            className={appClasses("right-panel-preview-content")}
          >
            {props.editing ? (
              <textarea
                value={props.draft}
                spellCheck="false"
                className={appClasses("preview-editor", {
                  nowrap: !props.wrap,
                })}
                onInput={(event) => {
                  (() => {
                    props.onUpdateDraft?.(
                      (
                        (event as unknown as Event)
                          .target as HTMLTextAreaElement
                      ).value,
                    );
                  })();
                }}
              />
            ) : derived.isMarkdown && props.mode === "preview" ? (
              <div
                className={appClasses("markdown-preview")}
                onClick={(event) => {
                  (() => {
                    clickMarkdown(event as unknown as MouseEvent);
                  })();
                }}
                dangerouslySetInnerHTML={{ __html: derived.markdownHtml ?? "" }}
              />
            ) : derived.isHtml && props.mode === "preview" && props.active ? (
              <iframe
                srcDoc={props.preview.content}
                sandbox="allow-scripts"
                title={props.preview.name}
              />
            ) : props.preview.kind === "docx" && props.mode === "preview" ? (
              <div
                className={appClasses("docx-preview")}
                dangerouslySetInnerHTML={{
                  __html:
                    (props.preview.content || props.preview.message) ?? "",
                }}
              />
            ) : props.preview.kind === "text" ? (
              <pre className={appClasses({ nowrap: !props.wrap })}>
                {props.preview.content}
              </pre>
            ) : props.preview.kind === "docx" ? (
              <pre>{props.preview.content || props.preview.message}</pre>
            ) : derived.imageUnavailable ? (
              <div className={appClasses("preview-large-file")}>
                <strong>{text("imagePreviewUnavailable")}</strong>
                {!derived.imageFailed && <span>{props.preview.message || text("imagePreviewMemory")}</span>}
                <a href={props.downloadUrl} download={props.preview.name}>
                  {text("downloadImage")}
                </a>
              </div>
            ) : props.preview.kind === "image" && props.active ? (
              <button
                type="button"
                title={text("viewFullImage")}
                className={appClasses("preview-image-button")}
                onClick={() => {
                  (() => {
                    props.onImage?.();
                  })();
                }}
              >
                <img
                  key={derived.imageKey}
                  src={props.sourceUrl}
                  alt={props.preview.name}
                  loading="lazy"
                  decoding="async"
                  onError={() => runInAction(() => { ui.failedImage = derived.imageKey; })}
                />
              </button>
            ) : props.preview.kind === "video" && props.active ? (
              <video controls={true} src={props.sourceUrl} preload="metadata" />
            ) : props.preview.kind === "audio" && props.active ? (
              <audio controls={true} src={props.sourceUrl} preload="metadata" />
            ) : props.preview.kind === "pdf" && props.active ? (
              <iframe src={props.sourceUrl} title={props.preview.name} />
            ) : (
              <div className={appClasses("right-panel-empty inline")}>
                <strong>{props.preview.name}</strong>
                <span>
                  {props.preview.message || text("unsupportedPreview")}
                </span>
              </div>
            )}
          </div>
        </div>
      </>
    ),
  };
}
