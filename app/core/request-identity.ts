import { AsyncLocalStorage } from "node:async_hooks";
import type { UserIdentity } from "./control-plane/identity.ts";

export type RequestIdentity = UserIdentity & { ownerSessionId?: string };
const identities = new AsyncLocalStorage<RequestIdentity | undefined>();
/** Only authenticated transport adapters or the host scheduler establish this context. */
export function withRequestIdentity<T>(identity: RequestIdentity | undefined, operation: () => T): T {
  return identities.run(identity ? Object.freeze({ ...identity }) : undefined, operation);
}
export function currentRequestIdentity(): RequestIdentity | undefined { return identities.getStore(); }
