export function reopenWorkspace() {
  const url = new URL(location.href);
  const launch = url.searchParams.get("pinoryLaunch");
  if (url.pathname.startsWith("/safe-mode")) url.pathname = launch && /^[a-f0-9]{32}$/.test(launch) ? `/launch/${launch}/` : "/";
  url.searchParams.delete("pinoryLaunch");
  url.searchParams.delete("startup");
  url.searchParams.delete("confirm");
  url.searchParams.delete("pinoryStartupRetry");
  location.replace(url);
}
