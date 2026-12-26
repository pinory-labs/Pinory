import { createElement, useEffect, useState, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { AuthRoot } from "./auth-root";
import type { AuthStatus } from "./app/auth-status";
import { applyDocumentTheme } from "./app/theme-preference";
import { BootScreen, StartupErrorBoundary } from "./react/BootScreen";
import "./styles.css";

type EntryProps = { status: AuthStatus; expireSession: (status: AuthStatus) => void };
type LoadEntry = () => Promise<ComponentType<EntryProps>>;
const loadWorkspace: LoadEntry = () => import("./react/WorkspaceHost").then(module => module.WorkspaceHost);
const loadDelivery: LoadEntry = () => import("./react/DeliveryHost").then(module => module.default);

function SignedInEntry({ load, ...props }: EntryProps & { load: LoadEntry }) {
  const [entry, setEntry] = useState<{ component: ComponentType<EntryProps> } | { error: unknown }>();
  useEffect(() => {
    let current = true;
    // Opening is already a loading state. Mount the entry as soon as its
    // code is available, without a Suspense fallback delaying the commit.
    void load().then(component => { if (current) setEntry({ component }); },
      error => { if (current) setEntry({ error }); });
    return () => { current = false; };
  }, [load]);
  if (entry && "error" in entry) throw entry.error;
  return entry ? createElement(entry.component, props) : createElement(BootScreen);
}

function mount() {
  const root = document.querySelector<HTMLElement>("#app");
  if (!root) throw new Error("Pinory app root is missing");
  applyDocumentTheme("light");
  createRoot(root).render(createElement(StartupErrorBoundary, null, createElement(AuthRoot, {
    render: (status, expireSession) => {
      const restricted = status.managedAccess?.restricted;
      return createElement(SignedInEntry, { key: restricted ? "delivery" : "workspace",
        load: restricted ? loadDelivery : loadWorkspace, status, expireSession });
    },
  })));
}

// The stylesheet and module download in parallel. Keep the styled HTML shell
// until the document loader switches the stylesheet to its active media.
const pendingStyles = Array.from(document.querySelectorAll<HTMLLinkElement>('link[data-workspace-style][media="print"]'));
if (pendingStyles.length === 0) mount();
else void Promise.all(pendingStyles.map(link => new Promise<void>(resolve => {
  link.addEventListener("load", () => resolve(), { once: true });
}))).then(mount);
