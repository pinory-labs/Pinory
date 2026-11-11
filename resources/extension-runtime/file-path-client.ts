import type { ExtensionFilePathRequest, ExtensionFilePathResult } from "./workspace-contract.ts";

type FilePathApi = {
  path: (input: ExtensionFilePathRequest) => Promise<ExtensionFilePathResult>;
};

export function createFilePathClient(files: FilePathApi) {
  async function convert(direction: ExtensionFilePathRequest["direction"], paths: readonly string[]): Promise<string[]> {
    if (paths.length === 0) return [];
    const output = [...paths];
    const indexes = paths.map((path, index) => needsConversion(direction, path) ? index : -1).filter(index => index >= 0);
    if (indexes.length === 0) return output;
    const result = await files.path({ direction, paths: indexes.map(index => paths[index]!) });
    if (!result || !Array.isArray(result.paths) || result.paths.length !== indexes.length
      || result.paths.some(path => typeof path !== "string")) {
      throw new Error("Invalid file path conversion response");
    }
    indexes.forEach((index, resultIndex) => { output[index] = result.paths[resultIndex]!; });
    return output;
  }

  return {
    toNative: (paths: readonly string[]) => convert("native", paths),
    toReference: (paths: readonly string[]) => convert("reference", paths),
    /** File clients that explicitly route shared resources to files.request.
     * Shared references stay references; they are never native open() paths. */
    async toOperationPaths(paths: readonly string[]): Promise<string[]> {
      const local = paths.filter(path => !/^pinory-share:\/\//i.test(path));
      const converted = await convert("native", local);
      let index = 0;
      return paths.map(path => /^pinory-share:\/\//i.test(path) ? path : converted[index++]!);
    }
  };
}

function needsConversion(direction: ExtensionFilePathRequest["direction"], path: string): boolean {
  const stableDataReference = /^pinory-data:\/\//i.test(path);
  const sharedReference = /^pinory-share:\/\//i.test(path);
  const absolutePath = path.startsWith("/") || /^[a-z]:[\\/]/i.test(path) || path.startsWith("\\\\");
  return direction === "native" ? stableDataReference || sharedReference || absolutePath : absolutePath;
}
