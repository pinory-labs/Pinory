import { existsSync } from "node:fs";
import { join } from "node:path";
import { resourcesDir } from "../../paths.ts";
import type { SandboxLayout, SandboxMount } from "./types.ts";

/** Shared SDK locations for runtime commands, package-relative imports and resource imports. */
export function extensionSdkMounts(filesystem: SandboxLayout["filesystem"]): SandboxMount[] {
  const source = join(resourcesDir, "extension-runtime");
  if (!existsSync(source)) throw new Error(`Extension SDK directory is missing: ${source}`);
  if (filesystem === "host") return [{ source, target: source }];
  // /pinory/packages/<identity>/runtime/../../../extension-runtime must resolve
  // to the same SDK as /pinory/sdk runtime commands and resources imports.
  return ["/pinory/sdk", "/pinory/extension-runtime", "/pinory/resources/extension-runtime"]
    .map(target => ({ source, target }));
}
