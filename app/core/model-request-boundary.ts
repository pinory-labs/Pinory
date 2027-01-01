/** Validate the SDK's actual request before handing credentials to the network. */
export function modelRequestTransport(baseUrl: string, transport = globalThis.fetch,
  allowPath?: (path: string) => boolean): typeof globalThis.fetch {
  const endpoint = modelEndpoint(baseUrl);
  const prefix = endpoint.pathname.replace(/\/+$/, "");
  return async (input, init) => {
    const url = modelEndpoint(typeof input === "object" && "url" in input ? input.url : input);
    if (url.origin !== endpoint.origin
      || !(url.pathname === prefix || url.pathname.startsWith(prefix + "/") || allowPath?.(url.pathname))) {
      throw new Error("Model request does not match its configured connection");
    }
    return transport(input, { ...init, redirect: "error" });
  };
}

function modelEndpoint(input: string | URL) {
  const url = new URL(input);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.hash)
    throw new Error("Invalid model connection URL");
  return url;
}

export function sameModelConnection(one: string, other: string) {
  const trim = (value: string) => value.trim().replace(/\/+$/, "");
  return !!trim(one) && trim(one) === trim(other);
}

export function redactModelSecrets(text: string, values: Iterable<string | undefined>): string {
  for (const form of modelSecretForms(values).sort((a, b) => b.length - a.length)) text = text.replaceAll(form, "[redacted]");
  return text;
}

export function modelSecretForms(values: Iterable<string | undefined>): string[] {
  const forms = new Set<string>();
  for (const value of values) if (value) {
    forms.add(value);
    try { forms.add(encodeURIComponent(value)); } catch { /* An invalid URI value still has literal and JSON forms. */ }
    forms.add(JSON.stringify(value).slice(1, -1));
  }
  return [...forms];
}
