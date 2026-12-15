import { createElement, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { AuthRoot } from "./auth-root";
import { applyDocumentTheme } from "./app/theme-preference";
import { BootScreen, StartupErrorBoundary } from "./react/BootScreen";
import "./styles.css";

applyDocumentTheme("light");
const WorkspaceHost = lazy(() => import("./react/WorkspaceHost").then(module => ({ default: module.WorkspaceHost })));
const DeliveryHost = lazy(() => import("./react/DeliveryHost"));

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("Pinory app root is missing");
createRoot(root).render(createElement(StartupErrorBoundary, null, createElement(AuthRoot, {
  render: (status, expireSession) => createElement(Suspense, { fallback: createElement(BootScreen, {}) },
    status.managedAccess?.restricted ? createElement(DeliveryHost, { status }) : createElement(WorkspaceHost, { status, expireSession })),
})));
