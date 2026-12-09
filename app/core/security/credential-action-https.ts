import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import type { CredentialActionDefinition } from "../../shared/credential-actions.ts";

const privateV4 = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) privateV4.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList(), privateV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const)
  privateV6.addSubnet(address, prefix, "ipv6");

export function publicCredentialAddress(address: string, family: number) {
  if (isIP(address) !== family) return false;
  return family === 4 ? !privateV4.check(address, "ipv4")
    : family === 6 && globalV6.check(address, "ipv6") && !privateV6.check(address, "ipv6");
}

export type CredentialActionResult = {
  status: "completed" | "rejected" | "unavailable";
  result?: string;
};
export type CredentialActionExecutor = (
  definition: CredentialActionDefinition, value: string, assertAllowed: () => void, signal: AbortSignal,
) => Promise<CredentialActionResult>;

type CredentialHttpsPorts = {
  lookup: (hostname: string) => Promise<{ address: string; family: number }[]>;
  request: (url: URL, options: import("node:https").RequestOptions,
    receive: (response: import("node:http").IncomingMessage) => void) => import("node:http").ClientRequest;
};

/** The caller cannot choose parameters, redirects, headers, or what to expose from a response. */
export function createHttpsCredentialAction({ lookup: resolveAddresses, request: send }: CredentialHttpsPorts): CredentialActionExecutor {
  return async (definition, value, assertAllowed, parent) => {
    const url = new URL(definition.url);
    const signal = AbortSignal.any([parent, AbortSignal.timeout(10_000)]);
    signal.throwIfAborted();
    const addresses = await resolveAddresses(url.hostname).catch(() => []);
    signal.throwIfAborted();
    const destination = addresses[0];
    if (!destination || addresses.some(({ address, family }) => !publicCredentialAddress(address, family)) ||
      !/^[a-zA-Z0-9._~+\/=-]{1,8192}$/.test(value)) return { status: "unavailable" };
    assertAllowed();
    return new Promise((resolve, reject) => {
      const outbound = send(url, {
        method: "GET", agent: false, signal, maxHeaderSize: 8192,
        family: destination.family, rejectUnauthorized: true, servername: url.hostname,
        lookup: (_hostname, _options, done) => done(null, destination.address, destination.family),
        headers: { authorization: `Bearer ${value}`, accept: "application/json", "accept-encoding": "identity" },
      }, async response => {
        const status = response.statusCode ?? 0;
        if (status < 200 || status >= 300 || !definition.publicResult) {
          response.destroy();
          resolve({ status: status >= 200 && status < 300 ? "completed" : status === 401 || status === 403 ? "rejected" : "unavailable" });
          return;
        }
        try {
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of response) {
            size += chunk.length;
            if (size > 64 * 1024) { response.destroy(); resolve({ status: "unavailable" }); return; }
            chunks.push(chunk);
          }
          const data: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
          const { field, values } = definition.publicResult;
          const returned = data && typeof data === "object" && !Array.isArray(data) && Object.hasOwn(data, field)
            ? (data as Record<string, unknown>)[field] : undefined;
          // Emit an author-approved constant, never any bytes from the server.
          const result = values.find(allowed => allowed === returned && !allowed.includes(value));
          resolve(result === undefined ? { status: "unavailable" } : { status: "completed", result });
        } catch { resolve({ status: "unavailable" }); }
      });
      outbound.once("error", () => signal.aborted ? reject(signal.reason) : resolve({ status: "unavailable" }));
      outbound.end();
    });
  };
}

export const executeHttpsCredentialAction = createHttpsCredentialAction({ lookup: host => lookup(host, { all: true }), request });
