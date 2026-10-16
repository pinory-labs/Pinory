import { MessagePort } from "node:worker_threads";
import { Readable, Writable } from "node:stream";

/**
 * Stream-shaped transport over a MessagePort.
 *
 * Local trusted module workers use this instead of worker_threads' stdio
 * streams. Reading those streams increments an internal port reference that
 * Worker.unref() cannot release, so an otherwise idle host process would stay
 * alive forever. The wire format is unchanged: WorkerRpc still receives
 * newline-delimited UTF-8 frames.
 */
export function createMessagePortStreams(port: MessagePort, keepAlive = false): { input: Readable; output: Writable; ref: () => void; unref: () => void } {
  const input = new Readable({ read() {} });
  const output = new Writable({
    write(chunk, _encoding, done) {
      try {
        port.postMessage(Buffer.from(chunk));
        done();
      } catch (error) {
        done(error as Error);
      }
    },
    final(done) {
      try { port.close(); } finally { done(); }
    },
  });
  const onMessage = (value: unknown) => {
    if (value === null) input.push(null);
    else input.push(Buffer.isBuffer(value) ? value : Buffer.from(value as ArrayBuffer));
  };
  const onClose = () => input.push(null);
  port.on("message", onMessage);
  port.once("close", onClose);
  port.start();
  // RPC request timers, service handles, or the host itself keep live work
  // referenced. An idle transport must not keep the process alive on its own.
  const ref = () => port.ref();
  const unref = () => port.unref();
  if (!keepAlive) unref();
  const close = () => {
    port.off("message", onMessage);
    port.off("close", onClose);
    input.push(null);
    port.close();
  };
  input.once("close", close);
  output.once("close", close);
  return { input, output, ref, unref };
}
