export function requiresApiAuthentication(pathname: string): boolean {
  return pathname.startsWith("/api/");
}
