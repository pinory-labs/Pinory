import type { ReactNode } from "react";
import type { WorkspaceViews } from "../../../resources/extension-runtime/workspace-theme-views";
import { WorkspaceThemeView } from "./WorkspaceThemeView";

/** The editor owns the form, input, and submit behavior. Themes can place its three blocks. */
export function WorkspaceComposerLayout({ views, input, submit, tools }: {
  views?: WorkspaceViews; input: ReactNode; submit: ReactNode; tools: ReactNode;
}) {
  const panel = views?.panels.composer;
  if (!views || !panel) return <><div className="composer-input-row">{input}{submit}</div>{tools}</>;
  return <WorkspaceThemeView views={views} panel={panel} area="composer" model={{ slots: {
    "composer-input": input, "composer-submit": submit, "composer-tools": tools,
  } }} />;
}
