import { createInterface } from "node:readline";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { respond } from "../../../app/core/test-fixtures/mcp-server.mjs";
import { getExtensionDataDirectories } from "../../../resources/extension-runtime/extension-context.ts";
import { requireExtensionDataDirectory } from "../../../resources/extension-runtime/extension-data.ts";

createInterface({ input: process.stdin }).on("line", line => {
  const message = JSON.parse(line);
  const send = result => process.stdout.write(`${JSON.stringify(result)}\n`);
  if (message.method === "tools/call" && message.params.name === "data") {
    const data = getExtensionDataDirectories("fixture", undefined, process.env.PINORY_EXTENSION_KIND);
    writeFileSync(join(requireExtensionDataDirectory(data), "mcp.txt"), process.env.PINORY_EXTENSION_KIND);
    send({ jsonrpc: "2.0", id: message.id, result: { resultType: "complete", content: [], structuredContent: {
      data, projectDir: process.env.PINORY_PROJECT_DIR, id: process.env.PINORY_EXTENSION_ID, kind: process.env.PINORY_EXTENSION_KIND,
      global: process.env.PINORY_GLOBAL_DATA_DIR, system: process.env.PINORY_SYSTEM_DATA_DIR
    } } });
  } else respond(message, send, true);
}).on("close", () => process.exit());
