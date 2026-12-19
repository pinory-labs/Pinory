import { fileURLToPath } from "node:url";

// The isolated runner may carry a different MCP release. Ship the implementation
// that provides the tool catalog and schema helpers used by this worker.
export const botWorkerBuild = {
  alias: { "@earendil-works/pi-mcp": fileURLToPath(import.meta.resolve("@earendil-works/pi-mcp")) },
};
