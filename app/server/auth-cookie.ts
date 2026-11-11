export const authCookieName = "pinory_auth";
export const authCookieMaxAgeSeconds = 30 * 24 * 60 * 60;

export function createAuthCookie(value: string, now = Date.now(), options: { expiresAt?: number; secure?: boolean } = {}): string {
  const expiresAt = options.expiresAt ?? now + authCookieMaxAgeSeconds * 1000;
  const expires = new Date(expiresAt).toUTCString();
  return `${authCookieName}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.max(0, Math.floor((expiresAt - now) / 1000))}; Expires=${expires}${options.secure ? "; Secure" : ""}`;
}

export function clearAuthCookie(): string {
  return `${authCookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export function readAuthCookie(header: string): string | undefined {
  const cookies = parseCookies(header);
  return cookies[authCookieName];
}

export function parseCookies(header: string): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null);
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!key) continue;
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      // Ignore malformed cookies instead of failing the authentication request.
    }
  }
  return cookies;
}
