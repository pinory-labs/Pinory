import { serveAppApi } from "../../../extension-runtime/app-http.ts";
import type { ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import { handleTaskServerApi } from "./lib/server-api.ts";

export async function handleTasksHttp(request: ExtensionServerApiRequest): Promise<void> {
  await serveAppApi(request, body => handleTaskServerApi({ ...request, body }));
}
