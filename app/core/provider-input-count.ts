import type { Api, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";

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

/** The Google adapter has no fetch injection; its SDK counter supports only a subset of complete requests. */
export async function sdkGoogleCount(model: Model<Api>, body: Record<string, any>, options?: SimpleStreamOptions): Promise<number> {
  if (body.config?.cachedContent || body.config?.systemInstruction || body.config?.tools?.length)
    throw Object.assign(new Error("The SDK cannot count the complete Gemini request"), { status: 501 });
  if (!options?.apiKey) throw Object.assign(new Error("No resolved authentication for the counter"), { status: 501 });
  const { GoogleGenAI } = await import("@google/genai");
  const client = new GoogleGenAI({ apiKey: options.apiKey, httpOptions: { baseUrl: model.baseUrl, apiVersion: "",
    headers: { ...model.headers, ...options.headers } as Record<string, string> } });
  return (await client.models.countTokens({ model: body.model, contents: body.contents,
    config: { abortSignal: options.signal, httpOptions: { timeout: Math.min(options.timeoutMs ?? 20_000, 20_000) } } })).totalTokens!;
}
