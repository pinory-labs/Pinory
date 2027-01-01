import { relative, resolve, isAbsolute } from "node:path";
import { agentDir } from "../paths.ts";
import { nativeCanonicalPath, type CanonicalPathReader } from "./resources.ts";
import { isPrivateManagedStoragePath } from "../project-storage-location.ts";
import { binaryTransferDirectoryName } from "../project-temp-layout.ts";

const binaryStage = `/.pi/pinory/${binaryTransferDirectoryName}`;

const privateEntries = new Set(["auth.json", "models.json", "settings.json", "pinory", "sessions", "sessions-trash"]);
const globalRoot = nativeCanonicalPath(agentDir);

/** Host control/credential files are not a project resource, even under a file alias. */
export function isHostPrivatePath(path: string, base?: string, readPath: CanonicalPathReader = nativeCanonicalPath): boolean {
  const direct = resolve(base ?? ".", path);
  const target = readPath(direct);
  const compared = process.platform === "win32" ? target.replaceAll("\\", "/").toLowerCase() : target;
  if (compared.endsWith(binaryStage) || compared.includes(binaryStage + "/")) return true;
  if (isPrivateManagedStoragePath(target)) return true;
  const suffix = relative(globalRoot, target);
  if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith("../") || suffix.startsWith("..\\")) return false;
  return privateEntries.has((suffix.split(/[\\/]/)[0] ?? "").toLowerCase());
}
