import { registerHooks } from "node:module";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export type NativeWorkerSdkView = { sourcePackage: string; sdkRoot: string };

function containedPath(root: string, target: string): string | undefined {
  const path = relative(root, target);
  if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) return;
  return path;
}

/** Preserve shipped SDK imports when a native worker executes a prepared copy. */
export function installNativeWorkerSdkView(executionPackage: string, view: NativeWorkerSdkView): void {
  // A worker has just one package principal for its lifetime. Ordinary imports,
  // including dependencies and other relative imports, keep Node's resolution.
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!specifier.startsWith("../") || !context.parentURL?.startsWith("file:"))
        return nextResolve(specifier, context);
      const importer = containedPath(executionPackage, fileURLToPath(context.parentURL));
      if (!importer || importer.split(sep).includes("node_modules"))
        return nextResolve(specifier, context);
      const logicalParent = pathToFileURL(resolve(view.sourcePackage, importer));
      const target = new URL(specifier, logicalParent);
      if (containedPath(view.sdkRoot, fileURLToPath(target)) === undefined)
        return nextResolve(specifier, context);
      return nextResolve(context.conditions.includes("require") ? fileURLToPath(target) : target.href, context);
    }
  });
}
