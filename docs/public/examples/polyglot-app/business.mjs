import { join } from "node:path";
import { z } from "zod/v4";
import { randomUUID } from "node:crypto";
import { withHistory } from "./history.mjs";

export const calculateInput = z.object({
  quantity: z.number().int().min(0).max(1_000_000),
  unitPriceCents: z.number().int().min(0).max(1_000_000),
}).strict();

// HTTP and Agent tools share the same validation, configuration and backend.
// The business module does not import either protocol implementation.
export async function calculate(context, input, operationId = randomUUID()) {
  const values = calculateInput.parse(input);
  const config = context.pinory.extensions.readConfigState(
    context.projectDir, context.extensionId, undefined, "app"
  ).effective;
  const native = config.backend === "native";
  const executable = native
    ? join(context.packageDir, "bin", `worker-${process.platform}-${process.arch}${process.platform === "win32" ? ".exe" : ""}`)
    : "python";
  const result = await context.pinory.security.runCommand({
    executable,
    arguments: [...(native ? [] : [join(context.packageDir, "worker.py")]), JSON.stringify(values)],
    ...(native ? {} : { environment: { language: "python", version: "3.12" } }),
    cwd: context.pinory.data.default,
    reason: "Run the package's calculation backend",
    constraints: { timeoutMs: 15_000, maxOutputBytes: 65_536 },
  });
  if (result.code !== 0 || result.timedOut) throw Error(result.stderr || "Business backend failed");
  const value = JSON.parse(result.stdout);
  return withHistory(context, state => {
    const existing = state.results.find(item => item.id === operationId);
    if (existing) return existing;
    const record = { ...value, ...values, id: operationId, completedAt: Date.now() };
    state.results = [...state.results.slice(-99), record];
    return record;
  });
}
