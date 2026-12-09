import type { AuthStatus } from "../../shared/identity";
export type { AuthStatus } from "../../shared/identity";

class AuthStatusHttpError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

export async function readAuthStatus(options: { timeoutMs?: number; onRetry?: () => void } = {}): Promise<AuthStatus> {
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs ?? 5_000);

    try {
      const response = await fetch("/api/auth/status", {
        signal: controller.signal,
        cache: "no-store",
        credentials: "same-origin"
      });
      if (!response.ok) throw new AuthStatusHttpError(response.status);
      const status = await response.json() as AuthStatus | null;
      if (!status || status.required !== true || typeof status.authenticated !== "boolean"
        || typeof status.initialized !== "boolean" || typeof status.setupCodeRequired !== "boolean"
        || status.authenticated && (typeof status.user?.userId !== "string" || !status.user.userId
          || typeof status.session?.id !== "string" || !status.session.id)) {
        throw new Error("服务器返回了无效的认证状态，请重试。");
      }
      return status;
    } catch (error) {
      controller.abort();
      const retryable = timedOut || error instanceof TypeError
        || (error instanceof AuthStatusHttpError && error.status >= 500);
      // A stalled connection must be aborted before retrying. A rejected or
      // expired session is a successful response and never enters this branch.
      if (attempt === 0 && retryable) {
        options.onRetry?.();
        continue;
      }
      if (timedOut) throw new Error("连接服务器超时，请重试。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
}
