export function requiresApiAuthentication(pathname: string): boolean {
  // Opaque iframe module requests omit host cookies. Only live, unguessable
  // view and capability URLs serve App content without host cookies. The
  // route handler validates the capability against the installed package.
  return pathname.startsWith("/api/") && !isAppSandboxPath(pathname);
}

export function isAppViewPath(pathname: string): boolean {
  return /^\/api\/apps\/view\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\//i.test(pathname);
}

export function isAppAssetPath(pathname: string): boolean {
  return /^\/api\/apps\/assets\/[A-Za-z0-9_-]{32,64}\//.test(pathname);
}

export function isAppSandboxPath(pathname: string): boolean {
  return isAppViewPath(pathname) || isAppAssetPath(pathname);
}
