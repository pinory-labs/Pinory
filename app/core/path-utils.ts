/** Core-facing re-export of the runtime-safe shared path contract. */
export {
  assertNativePathInput,
  isPathInsideDirectory,
  isSameOrInsideDirectory,
  normalizePathInput,
  normalizeRelativePathForCompare,
  pathKey,
  pathsEqual,
} from "../../resources/extension-runtime/path.ts";
