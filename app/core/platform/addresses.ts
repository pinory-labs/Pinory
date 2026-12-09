import { isIP } from "node:net";

function isLocalNetworkHost(value: string): boolean {
  const host = value.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
      host.endsWith(".lan") || host.endsWith(".home.arpa")) return true;

  const kind = isIP(host);
  if (kind === 4) {
    const octets = host.split(".").map(Number);
    return octets[0] === 10 ||
      octets[0] === 127 ||
      (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
      (octets[0] === 192 && octets[1] === 168) ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 100 && octets[1]! >= 64 && octets[1]! <= 127);
  }
  if (kind === 6)
    return host === "::1" || /^(?:fc|fd|fe[89ab])/i.test(host);

  // Single-label names are local machine names such as "loyos-pc".
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host);
}

/** Only an administrator's explicit connection can add an account trust root. */
export function accountOrigin(input: string): URL {
  const url = new URL(input);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('只需填写用户系统网址，不要包含页面路径或凭据');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalNetworkHost(url.hostname)))
    throw new Error('用户系统需要 HTTPS；本机开发可使用本机或内网地址的 HTTP');
  return url;
}
export function trustedEndpoint(input: string, origin: string): URL {
  const url = new URL(input);
  if (url.origin !== origin || url.username || url.password || url.hash) throw new Error('账号服务返回了不可信的接口地址');
  return url;
}

/** A local account service may register a LAN address in a development deployment. */
export function pinoryHostOrigin(input: string, accountIssuer: string): URL {
  const url = new URL(input);
  const issuer = new URL(accountIssuer);
  if (url.protocol === 'http:' && issuer.protocol === 'http:' &&
      isLocalNetworkHost(issuer.hostname) && isLocalNetworkHost(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash && url.pathname === '/') return url;
  return accountOrigin(input);
}
export function serviceOrigin(input: string): URL {
  return accountOrigin(input);
}
