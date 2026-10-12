import type { JsonValue, ExtensionServerApiRequest } from "../../../extension-runtime/pinory-host.ts";
import {
  inspectOpenClawStoreResource,
  installOpenClawStoreResource,
  readOpenClawAiReviewVerdict,
  readOpenClawSecurityRequest,
  readOpenClawStoreSearchKind,
  searchOpenClawStore
} from "./openclaw-store.ts";

export async function handlePluginManagerServerApi(request: ExtensionServerApiRequest): Promise<JsonValue> {
  const action = readString(request.body, "action");
  const projectDir = request.context.projectDir;
  switch (action) {
    case "openclaw-store-search":
      return await searchOpenClawStore(
        projectDir,
        readString(request.body, "query"),
        readOptionalNumber(request.body, "limit") ?? 20,
        readOpenClawStoreSearchKind(readOptionalString(request.body, "kind")),
        readOptionalString(request.body, "sourceId")
      );
    case "openclaw-store-inspect":
      return await inspectOpenClawStoreResource(
        projectDir,
        readString(request.body, "sourceId"),
        readString(request.body, "slug"),
        readOpenClawSecurityRequest(request.body)
      );
    case "openclaw-store-install":
      return {
        success: true,
        install: await installOpenClawStoreResource({
          projectDir,
          sourceId: readString(request.body, "sourceId"),
          slug: readString(request.body, "slug"),
          scope: readOptionalString(request.body, "scope") === "global" ? "global" : "project",
          overwrite: readOptionalBoolean(request.body, "overwrite") === true,
          securityRequest: readOpenClawSecurityRequest(request.body),
          securityScanId: readOptionalString(request.body, "securityScanId") ?? readOptionalString(request.body, "scanId"),
          confirmSecurityWarnings: readOptionalBoolean(request.body, "confirmSecurityWarnings") === true,
          aiReviewSummary: readOptionalString(request.body, "aiReviewSummary"),
          aiReviewVerdict: readOpenClawAiReviewVerdict(readOptionalString(request.body, "aiReviewVerdict"))
        })
      };
    default:
      throw new Error("Invalid request");
  }
}

function readString(body: Record<string, unknown>, key: string): string {
  const value = body[key];
  if (typeof value !== "string") throw new Error("Invalid request");
  return value;
}

function readOptionalString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("Invalid request");
  return value;
}

function readOptionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error("Invalid request");
  return value;
}

function readOptionalNumber(body: Record<string, unknown>, key: string): number | undefined {
  const value = body[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Invalid request");
  return value;
}
