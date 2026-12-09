import { useSyncExternalStore } from "react";
import { getLaunchDialog, setLaunchDialog, subscribeLaunchDialog } from "../app/app-platform";
import { PlatformCenter } from "./PlatformCenter";
import type { WorkspaceActivity } from "../app/workspace-activity";

export function ConnectedPlatformCenter({ dark, activity }: { dark: boolean; activity: WorkspaceActivity }) {
  const launchDialog = useSyncExternalStore(subscribeLaunchDialog, getLaunchDialog);
  return <PlatformCenter dark={dark} activity={activity} launchDialog={launchDialog} onClose={() => setLaunchDialog(undefined)} />;
}
