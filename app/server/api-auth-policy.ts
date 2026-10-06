export function requiresApiAuthentication(pathname: string): boolean {
  // Opaque iframe module requests omit host cookies. Only live, unguessable
  // view URLs serve static assets; appView still checks their connection lease.
  return pathname.startsWith("/api/") && !isAppViewPath(pathname);
}

export function isAppViewPath(pathname: string): boolean {
  return /^\/api\/apps\/view\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\//i.test(pathname);
}
