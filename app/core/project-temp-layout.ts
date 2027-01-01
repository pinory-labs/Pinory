/** Only these two namespaces are disposable. The project .pi/tmp root is not a scratch directory. */
export const resultAreas = ["mcp-results", "tool-results"] as const;
export type ResultArea = typeof resultAreas[number];
export const resultDay = 86_400_000;
export const resultRetention = 7 * resultDay;
export const binaryTransferDirectoryName = "binary-transfers";
const uuid = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
const formats = {
  "mcp-results": { result: new RegExp(`^mcp-result-${uuid}\\.json$`), partial: new RegExp(`^\\.mcp-result-${uuid}\\.json\\.\\d+\\.tmp$`) },
  "tool-results": { result: /^tool-result-[0-9a-f]{64}\.txt$/, partial: new RegExp(`^tool-result-[0-9a-f]{64}\\.txt\\.${uuid}\\.tmp$`) }
};
export function isResultArea(value: string): value is ResultArea { return resultAreas.some(area => area === value); }
export const publishedResultPattern = (area: ResultArea) => formats[area].result;
export const resultDirectory = (area: ResultArea) => `.pi/tmp/${area}`;
export function isMcpResultPath(path: string) {
  const prefix = resultDirectory("mcp-results") + "/";
  return path.startsWith(prefix) && publishedResultPattern("mcp-results").test(path.slice(prefix.length));
}
export function resultFileLifetime(area: ResultArea, name: string) {
  return formats[area].result.test(name) ? resultRetention : formats[area].partial.test(name) ? resultDay : undefined;
}
