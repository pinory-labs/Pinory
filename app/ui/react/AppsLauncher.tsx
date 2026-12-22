import { AppsLauncher as Launcher, type AppsLauncherProps, type LauncherApp } from "../../../sdk/theme/@pinory/theme-ui/AppsLauncher";
import { useUiText } from "../app/interface-messages";
import { AppIcon } from "./WorkspaceIcon";

export type { AppsLauncherProps, LauncherApp };

export function AppsLauncher<T extends LauncherApp>(props: AppsLauncherProps<T>) {
  return <Launcher {...props} text={useUiText()} icon={AppIcon} />;
}
