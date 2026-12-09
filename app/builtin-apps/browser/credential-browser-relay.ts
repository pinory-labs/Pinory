import { lookup } from "node:dns/promises";
import { connect, type Socket } from "node:net";
import { once } from "node:events";
import { finished } from "node:stream/promises";
import { z } from "zod";
import { publicCredentialAddress } from "../../core/security/credential-action-https.ts";

const socketId = z.string().uuid();
const chunkBytes = 64 * 1024;
const methods = ["tls.open", "tls.read", "tls.write", "tls.close"];
type Network = {
  resolve(hostname: string): Promise<{ address: string; family: number }[]>;
  connect(options: { host: string; family: number; port: number }): Socket;
};
const network: Network = { resolve: hostname => lookup(hostname, { all: true }), connect };

/** TLS stays end to end. The isolated worker cannot select an address, host or port. */
export class CredentialBrowserRelay {
  private readonly sockets = new Map<string, { socket: Socket; reading: boolean; writing: boolean }>();
  private readonly signal: AbortSignal;
  private readonly origin: URL;
  private readonly network: Network;
  private destination?: Promise<{ address: string; family: number }>;
  private bytes = 0;
  private opens = 0;

  constructor(origin: URL, signal: AbortSignal, ports = network) {
    this.origin = origin;
    this.signal = signal;
    this.network = ports;
    signal.addEventListener("abort", this.abort, { once: true });
  }

  async call(method: string, input: unknown, signal: AbortSignal) {
    if (!methods.includes(method)) throw new Error("Unsupported browser relay operation");
    signal = AbortSignal.any([signal, this.signal]);
    signal.throwIfAborted();
    if (method === "tls.open") {
      const id = socketId.parse(input);
      if (++this.opens > 64 || this.sockets.size >= 12 || this.sockets.has(id)) throw new Error("Browser connection limit");
      this.destination ??= this.resolveDestination();
      const destination = await this.destination;
      signal.throwIfAborted();
      if (this.sockets.size >= 12 || this.sockets.has(id)) throw new Error("Browser connection limit");
      const socket = this.network.connect({ host: destination.address, family: destination.family, port: Number(this.origin.port || 443) });
      socket.on("error", () => socket.destroy());
      socket.once("close", () => this.sockets.delete(id));
      this.sockets.set(id, { socket, reading: false, writing: false });
      try { await once(socket, "connect", { signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]) }); }
      catch (error) { socket.destroy(); throw error; }
      return;
    }
    if (method === "tls.write") {
      const { id, data } = z.strictObject({ id: socketId, data: z.string().max(Math.ceil(chunkBytes / 3) * 4) }).parse(input);
      const link = this.sockets.get(id);
      if (!link || link.writing) throw new Error("Browser connection closed");
      const bytes = Buffer.from(data, "base64");
      this.charge(bytes.length);
      link.writing = true;
      try {
        await new Promise<void>((resolve, reject) => link.socket.write(bytes, error => error ? reject(error) : resolve()));
      } finally { link.writing = false; }
      return;
    }
    const id = socketId.parse(input);
    const link = this.sockets.get(id);
    if (method === "tls.close") { link?.socket.destroy(); return; }
    if (!link) return null;
    if (link.reading) throw new Error("Browser relay is already reading");
    link.reading = true;
    try {
      const s = link.socket;
      if (!s.destroyed && !s.readableEnded && !s.readableLength) {
        const wait = new AbortController();
        const options = { signal: AbortSignal.any([wait.signal, signal]) };
        try { await Promise.race([once(s, "readable", options), finished(s, { ...options, cleanup: true, writable: false })]); }
        finally { wait.abort(); }
      }
      if (!s.readableLength) return null;
      const bytes: Buffer = s.read(Math.min(s.readableLength, chunkBytes));
      this.charge(bytes.length);
      return bytes.toString("base64");
    } finally { link.reading = false; }
  }

  close() {
    this.signal.removeEventListener("abort", this.abort);
    for (const { socket } of this.sockets.values()) socket.destroy();
    this.sockets.clear();
  }
  private readonly abort = () => this.close();

  private charge(bytes: number) {
    if ((this.bytes += bytes) > 24 * 1024 * 1024 || bytes > chunkBytes) {
      this.close();
      throw new Error("Browser transfer limit");
    }
  }

  private async resolveDestination() {
    const addresses = await this.network.resolve(this.origin.hostname.replace(/^\[|\]$/g, ""));
    if (!addresses.length || addresses.some(({ address, family }) => !publicCredentialAddress(address, family)))
      throw new Error("Browser destination is not public");
    return addresses[0]!;
  }
}
