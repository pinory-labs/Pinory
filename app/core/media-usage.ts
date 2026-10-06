export type MediaUsage = {
  inputTokens?: number; outputTokens?: number; totalTokens?: number;
  cost?: number; pricing: "reported" | "unknown";
};

export function readMediaUsage(value: unknown): MediaUsage | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const data = value as Record<string, unknown>;
  const number = (...keys: string[]) => {
    const found = keys.map(key => data[key]).find(item => typeof item === "number" && Number.isFinite(item) && item >= 0);
    return typeof found === "number" ? found : undefined;
  };
  const inputTokens = number("inputTokens", "input_tokens", "prompt_tokens", "input");
  const outputTokens = number("outputTokens", "output_tokens", "completion_tokens", "output");
  const totalTokens = number("totalTokens", "total_tokens");
  const cost = number("cost", "total_cost");
  if ([inputTokens, outputTokens, totalTokens, cost].every(item => item === undefined)) return undefined;
  return { ...(inputTokens !== undefined ? { inputTokens } : {}), ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}), ...(cost !== undefined ? { cost } : {}), pricing: cost === undefined ? "unknown" : "reported" };
}
