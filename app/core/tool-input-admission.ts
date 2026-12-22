import { toolInputError } from "../../resources/extension-runtime/tool-input-contract.ts";

/** Runtime policy for one declaration batch. Never expose malformed schemas to Pi
 * or copy extension-controlled diagnostics into the system prompt. */
export class ToolInputAdmission {
  private readonly source: string;
  private rejected = 0;

  constructor(source: string) {
    this.source = source.slice(0, 160).replace(/[\x00-\x1f\x7f]/g, "?");
  }

  accepts(name: string, input: unknown): boolean {
    const error = toolInputError(name, input);
    if (!error) return true;
    if (++this.rejected <= 3) console.warn(`[pinory] Skipped invalid tool (${this.source}): ${error.message}`);
    return false;
  }

  filter<T extends { name: string; inputSchema: unknown }>(tools: readonly T[]): T[] {
    return tools.filter(tool => this.accepts(tool.name, tool.inputSchema));
  }
}
