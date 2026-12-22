// Node consumers (including component tests) have no HTTP origin.
import { InterfaceLocaleStore } from "./interface-locales.ts";
import { resourcesDir } from "./paths.ts";
import { join } from "node:path";
import type { InterfacePreferenceState } from "../shared/interface-locales.ts";

const system = join(resourcesDir, "locales");
export const initialCatalogs = await new InterfaceLocaleStore(system).read([], { checkAll: true });
export const initialInterfacePreference: InterfacePreferenceState | undefined = undefined;
export async function fetchCatalogs(_tags: readonly string[], _scope?: { projectId: string; sessionId: string }, _signal?: AbortSignal) {
  return initialCatalogs;
}
