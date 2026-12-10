import { displayText, type DisplayLocales } from "../../shared/extension-display.ts";
import { mcpToolPrefix, qualifiedMcpToolName } from "../../shared/mcp-tool-name.ts";

type PackageDisplay = {
  kind: "app" | "plugin"; id: string; name: string; servers: readonly string[];
  tools?: Record<string, DisplayLocales>;
};

/** Resolve presentation from installed packages without loading or activating a tool. */
export function mcpDisplayNames(packages: Iterable<PackageDisplay>, language: string, registered: readonly { name: string; label?: string }[]) {
  const owners = new Map<string, string>(), titles = new Map<string, string>();
  for (const pkg of packages) {
    for (const server of pkg.servers) owners.set(mcpToolPrefix(pkg.kind, pkg.id, server), pkg.name);
    for (const [id, locales] of Object.entries(pkg.tools ?? {})) {
      const [server, tool] = id.split("/");
      const title = displayText(locales, language, "name");
      if (server && tool && title) titles.set(qualifiedMcpToolName({ toolPrefix: mcpToolPrefix(pkg.kind, pkg.id, server) }, tool), title);
    }
  }
  for (const { name, label } of registered) {
    if (label && name.startsWith("mcp__") && !titles.has(name)) titles.set(name, label);
  }
  return (name: string): string | undefined => {
    if (!name.startsWith("mcp__")) return;
    for (let end = name.lastIndexOf("__"); end > 3; end = name.lastIndexOf("__", end - 1)) {
      const owner = owners.get(name.slice(0, end + 2));
      if (owner) return `${owner} › ${titles.get(name) ?? name.slice(end + 2)}`;
    }
    return titles.get(name);
  };
}
