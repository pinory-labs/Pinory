export function saveVerificationLanguage(
  origin: string,
  authenticatedFetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  preference?: string,
): Promise<void>;
