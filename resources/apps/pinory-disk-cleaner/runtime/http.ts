import { serveAppApi } from "../../../extension-runtime/app-http.ts";
import type { ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import { clean, readState, saveRule, scan, summarizePlan, toggleRule } from "./domain.ts";
import { rootSchema, readSchema, cleanSchema, ruleSchema, toggleSchema } from "./schemas.ts";
import { cleanerChanged } from "./changes.ts";

export async function handleCleanerHttp(request: ExtensionServerApiRequest): Promise<void> {
  const dataDir = request.context.pinory.data.project;
  if (!dataDir) throw new Error("Project data directory is unavailable");
  await serveAppApi(request, async (body, progress) => {
    let result: unknown;
    switch (body.action) {
      case "read": return readState(dataDir, readSchema.parse(body));
      case "scan": {
        const args = rootSchema.parse(body);
        result = summarizePlan(scan(dataDir, args.roots, args.ruleIds)); break;
      }
      case "clean": {
        const args = cleanSchema.parse(body);
        result = await clean(dataDir, args.planId, { mode: args.selectionMode, findingIds: args.findingIds, excludedFindingIds: args.excludedFindingIds }, args.confirmation,
          (value, total, message) => progress({ progress: value, total, message })); break;
      }
      case "save_rule": result = saveRule(dataDir, ruleSchema.parse(body)); break;
      case "toggle_rule": {
        const args = toggleSchema.parse(body); result = { rules: toggleRule(dataDir, args.id, args.enabled) }; break;
      }
      default: throw new Error("Unknown cleaner operation");
    }
    cleanerChanged(request.context.projectDir);
    return result;
  });
}
