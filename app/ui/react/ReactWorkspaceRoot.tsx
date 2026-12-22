import { useEffect, useRef, useState } from "react";
import { watchOwnerSession } from "../app/auth-session";
import type { AuthStatus } from "../app/auth-status";
import { createWorkspaceController } from "../app/workspace-controller";
import { Workspace } from "./Workspace";
import { hasTrustedChrome } from "./WorkspaceFrontend";
import type { WorkspacePreset } from "../../shared/workspace-presentation";
import type { ExecutionMode } from "../../shared/execution-mode";
import type { WorkspaceTheme, WorkspaceThemePreferences } from "../../../resources/extension-runtime/workspace-theme";
import type { LoadWorkspaceResource, WorkspaceResourceError } from "./useWorkspaceThemeResources";
import type { WorkspaceThemeDataTransport } from "../app/workspace-presentation";
import { BootScreen } from "./BootScreen";

export function ReactWorkspaceRoot(props: {
  initialAuthStatus: AuthStatus;
  onSessionExpired: (status: AuthStatus) => void;
  preset: WorkspacePreset;
  theme: WorkspaceTheme;
  preferences?: WorkspaceThemePreferences;
  themeData?: WorkspaceThemeDataTransport;
  presentationProject?: string;
  loadResource: LoadWorkspaceResource;
  onResourceError?: (kind: WorkspaceResourceError) => void;
  onPresented: () => void;
  onActiveProjectChange: (projectId: string, mode: ExecutionMode) => void;
}) {
  const latest = useRef(props); latest.current = props;
  const [controller, setController] = useState<ReturnType<typeof createWorkspaceController> | null>(null);
  const [startupError, setStartupError] = useState<Error>();
  useEffect(() => {
    let disposed = false;
    let instance: ReturnType<typeof createWorkspaceController> | undefined;
    let stopWatching: (() => void) | undefined;
    // React's development probe cleans up before this microtask. No speculative
    // constructor or render can start a Core request, event stream or App view.
    queueMicrotask(() => {
      if (disposed) return;
      try {
        instance = createWorkspaceController({
          initialAuthStatus: latest.current.initialAuthStatus,
          settingsShareWorkspace: narrow => !narrow && hasTrustedChrome(latest.current.theme),
        });
        instance.lifecycle.connect();
        stopWatching = watchOwnerSession(latest.current.initialAuthStatus, status => latest.current.onSessionExpired(status));
        setController(instance);
      } catch (cause) {
        instance?.lifecycle.dispose();
        setStartupError(cause instanceof Error ? cause : new Error(String(cause)));
      }
    });
    return () => { disposed = true; stopWatching?.(); instance?.lifecycle.dispose(); };
  }, []);
  if (startupError) throw startupError;
  return controller ? <Workspace v={controller.view} preset={props.preset} theme={props.theme} loadResource={props.loadResource}
    themeData={props.themeData} preferences={props.preferences} presentationProject={props.presentationProject}
    onResourceError={props.onResourceError} onPresented={props.onPresented}
    onActiveProjectChange={props.onActiveProjectChange} />
    : <BootScreen />;
}
