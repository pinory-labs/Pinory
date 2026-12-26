export class ReadHttpError extends Error {
  readonly status: number;
  constructor(status: number, message = `HTTP ${status}`) {
    super(message);
    this.status = status;
  }
}

function retryable(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException && ["TimeoutError", "AbortError"].includes(error.name)
    || error instanceof ReadHttpError && [408, 500, 502, 503, 504].includes(error.status);
}

/** Recover transient read failures once, without retrying a rejected session or a mutation. */
export async function retryRead<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  signal?.throwIfAborted();
  try { return await read(); }
  catch (error) {
    if (signal?.aborted || !retryable(error)) throw error;
  }
  await new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, 250);
    signal?.addEventListener("abort", abort, { once: true });
  });
  signal?.throwIfAborted();
  return read();
}
