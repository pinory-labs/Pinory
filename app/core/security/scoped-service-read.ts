// Assigned only at a concrete host service's read entry point. An SDK caller
// passing the same operation name to enforceExecution gains no default access.
const scopedRead = Symbol("scoped-service-read");

export function markScopedServiceRead<T extends object>(request: T): T {
  return { ...request, [scopedRead]: true };
}

export function isScopedServiceRead(request: object): boolean {
  return (request as Record<symbol, unknown>)[scopedRead] === true;
}
