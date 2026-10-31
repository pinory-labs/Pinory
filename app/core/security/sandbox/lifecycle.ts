/** Share in-flight work and successful completion, but allow retry after failure. */
export function retryableCleanup(operation: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined;
  return () => {
    pending ??= Promise.resolve().then(operation).catch(error => {
      pending = undefined;
      throw error;
    });
    return pending;
  };
}
