import { relative, resolve, isAbsolute } from "node:path";
import { agentDir } from "../paths.ts";
import { nativeCanonicalPath } from "./resources.ts";

const privateEntries = new Set(["auth.json", "models.json", "settings.json", "pinory", "sessions", "sessions-trash"]);
const globalRoot = nativeCanonicalPath(agentDir);

/** Host control/credential files are not a project resource, even under a file alias. */
export function isHostPrivatePath(path: string, base?: string): boolean {
  const target = nativeCanonicalPath(resolve(base ?? ".", path));
  const suffix = relative(globalRoot, target);
  if (isAbsolute(suffix) || suffix === ".." || suffix.startsWith("../") || suffix.startsWith("..\\")) return false;
  return privateEntries.has((suffix.split(/[\\/]/)[0] ?? "").toLowerCase());
}
