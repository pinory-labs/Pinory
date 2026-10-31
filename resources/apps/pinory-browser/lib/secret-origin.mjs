import { evaluate } from "./cdp.mjs";

export async function readSecretOrigin(manager, session) {
  const runtime = await manager.ensureInteraction(session);
  return await connectionSecretOrigin(runtime.connection);
}

export async function assertSecretOrigin(connection, expectedOrigin, signal) {
  assertInputActive(signal);
  if (expectedOrigin && await connectionSecretOrigin(connection) !== expectedOrigin) {
    throw new Error("Credential input cancelled because the target website changed; request approval again");
  }
  assertInputActive(signal);
}

function assertInputActive(signal) {
  if (!signal?.aborted) return;
  const error = new Error("Credential input was cancelled");
  error.name = "AbortError";
  throw error;
}

async function connectionSecretOrigin(connection) {
  const value = await evaluate(connection, "location.origin");
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && url.origin === value) return value;
  } catch { /* Fail closed for opaque or non-web origins. */ }
  throw new Error("Credential input requires an HTTP(S) website origin");
}
