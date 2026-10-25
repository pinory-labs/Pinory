export type AppLaunchOptions = { exclusive: boolean; agentPanel: boolean };

export function readAppLaunchOptions(url: URL): AppLaunchOptions {
  const exclusive = /^\/launch\/[a-f0-9]{32}\/$/.test(url.pathname) && url.searchParams.get("exclusive") === "1";
  return { exclusive, agentPanel: exclusive && url.searchParams.get("agent") === "1" };
}

export function appLaunchUrl(base: string, options: AppLaunchOptions): string {
  const url = new URL(base, "http://pinory.local");
  url.searchParams.delete("exclusive"); url.searchParams.delete("agent");
  if (options.exclusive) {
    url.searchParams.set("exclusive", "1");
    if (options.agentPanel) url.searchParams.set("agent", "1");
  }
  return url.pathname + url.search;
}
