import { handleFileApi } from "./file-api.ts";
import type { ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import { notifyAppDataChanged } from "../../../extension-runtime/app-data-changed.ts";
import { createFileAccess } from "./file-access.ts";

/** Files business transport belongs to this App; the host only dispatches it. */
export async function handleFilesHttp(request: ExtensionServerApiRequest): Promise<void> {
  const { request: incoming, response, url, projectDir, onResourcesChanged, pinory } = request.context;
  if (!incoming || !response || !url) throw new Error("Files App HTTP context is unavailable");
  const handled = await handleFileApi({ request: incoming, response, url, project: { id: projectDir, path: projectDir },
    access: createFileAccess(projectDir, pinory.security.enforceExecution),
    files: pinory.files,
    onFilesChanged: () => notifyAppDataChanged("pinory-files", projectDir, true),
    onProjectFilesChanged: async () => { notifyAppDataChanged("pinory-files", projectDir); await onResourcesChanged?.(); } });
  if (!handled) throw new Error("Unknown Files App operation");
}
