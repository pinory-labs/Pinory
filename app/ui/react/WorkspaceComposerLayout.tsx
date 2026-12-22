import type { ReactNode } from "react";

/** The editor owns the form, input, and submit behavior.  */
export function WorkspaceComposerLayout({ input, submit, tools }: {
   input: ReactNode; submit: ReactNode; tools: ReactNode;
}) {
  return <><div className="composer-input-row">{input}{submit}</div>{tools}</>;
}
