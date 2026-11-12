import type { ProcessAdapter } from "../types.ts";

/** OS termination remains with the authorized execution boundary. A Worker or
 * service owner can release streams/leases first, rather than being killed as a PID. */
export abstract class OwnedProcessAdapter implements ProcessAdapter {
  abstract readonly namespace: ProcessAdapter["namespace"];
  private readonly stopOwner: () => Promise<void>;
  constructor(stopOwner: () => Promise<void>) { this.stopOwner = stopOwner; }
  stop(): Promise<void> { return this.stopOwner(); }
}
