import { handleFileApi } from "./file-api.ts";
import type { ExtensionServerApiRequest } from "../../../plugin-runtime/pinory-host.ts";

/** Files business transport belongs to this App; the host only dispatches it. */
export async function handleFilesHttp(request: ExtensionServerApiRequest): Promise<void> {
  const { request: incoming, response, url, projectDir, pinory, onResourcesChanged } = request.context;
  if (!incoming || !response || !url) throw new Error("Files App HTTP context is unavailable");
  const handled = await handleFileApi({ request: incoming, response, url, project: { id: projectDir, path: projectDir }, pinory,
    onProjectFilesChanged: async () => { await onResourcesChanged?.(); } });
  if (!handled) throw new Error("Unknown Files App operation");
}
