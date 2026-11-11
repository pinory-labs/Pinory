import { useSyncExternalStore } from "react";
import { getLaunchDialog, setLaunchDialog, subscribeLaunchDialog } from "../app/app-platform";
import { PlatformCenter } from "./PlatformCenter";

export function ConnectedPlatformCenter({ dark }: { dark: boolean }) {
  const launchDialog = useSyncExternalStore(subscribeLaunchDialog, getLaunchDialog);
  return <PlatformCenter dark={dark} launchDialog={launchDialog} onClose={() => setLaunchDialog(undefined)} />;
}
