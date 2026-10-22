import { handleFileApi } from "./file-api.ts";
import type { ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";

/** Files business transport belongs to this App; the host only dispatches it. */
export async function handleFilesHttp(request: ExtensionServerApiRequest): Promise<void> {
  const { request: incoming, response, url, projectDir, onResourcesChanged } = request.context;
  if (!incoming || !response || !url) throw new Error("Files App HTTP context is unavailable");
  const handled = await handleFileApi({ request: incoming, response, url, project: { id: projectDir, path: projectDir },
    onProjectFilesChanged: async () => { notifyAppDataChanged("pinory-files", projectDir); await onResourcesChanged?.(); } });
  if (!handled) throw new Error("Unknown Files App operation");
}
