import type { Api, Model } from "@earendil-works/pi-ai";

export type InputCountRequest = {
  model: Model<Api>;
  payload: unknown;
  countInputTokens: () => Promise<number>;
};

const pick = (body: Record<string, unknown>, fields: string[]) =>
  Object.fromEntries(fields.filter(key => body[key] !== undefined).map(key => [key, body[key]]));

/** Count with the actual HTTP request's auth, endpoint and headers, supplied by Pi's public fetch option. */
export async function sdkHttpCount(request: Request, body: Record<string, unknown>, model: Model<Api>, fetch: typeof globalThis.fetch): Promise<number> {
  const headers = Object.fromEntries(request.headers);
  delete headers["content-length"];
  const url = new URL(request.url);
  const query = Object.fromEntries(url.searchParams);
  url.search = "";
  const options = { signal: request.signal, timeout: 20_000, maxRetries: 0 };
  if (model.api === "google-generative-ai") {
    if (body.cachedContent || body.systemInstruction || body.tools || !Array.isArray(body.contents)
      || !url.pathname.endsWith(":streamGenerateContent"))
      throw Object.assign(new Error("The counter cannot count this complete Gemini request"), { status: 501 });
    url.pathname = url.pathname.slice(0, -":streamGenerateContent".length) + ":countTokens";
    const response = await fetch(url, { method: "POST", headers, redirect: "error",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(options.timeout)]), body: JSON.stringify({ contents: body.contents }) });
    if (!response.ok) {
      await response.body?.cancel();
      throw Object.assign(new Error(`Gemini counter returned HTTP ${response.status}`), { status: response.status });
    }
    return ((await response.json()) as { totalTokens: number }).totalTokens;
  }
  if (model.api === "openai-responses") {
    const { default: OpenAI } = await import("openai");
    const client = new OpenAI({ apiKey: "header-owned", baseURL: url.href.replace(/\/responses\/?$/, ""), defaultHeaders: headers, defaultQuery: query, fetch });
    const payload = pick(body, ["model", "input", "instructions", "tools", "tool_choice", "parallel_tool_calls", "reasoning", "text", "conversation", "previous_response_id", "truncation", "personality"]);
    return (await client.responses.inputTokens.count(payload as never, options)).input_tokens;
  }
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  // Anthropic's SDK adds /v1 itself; keep the same proxy prefix as generation.
  const client = new Anthropic({ apiKey: null, authToken: null, baseURL: url.href.replace(/\/v1\/messages\/?$/, ""), defaultHeaders: headers, defaultQuery: query, fetch });
  const payload = pick(body, ["model", "messages", "system", "tools", "tool_choice", "thinking", "betas", "output_config"]);
  // The generation SDK has already moved beta features from the body to headers.
  // Return them to SDK parameters so countTokens preserves them when adding its feature.
  if (headers["anthropic-beta"]) payload.betas = headers["anthropic-beta"].split(",").map(value => value.trim()).filter(Boolean);
  return (await client.beta.messages.countTokens(payload as never, options)).input_tokens;
}
