/** Shared author intent. Runtime-specific instructions and permissions belong to each execution surface. */
export function agentIdentityPrompt(name: string, duty?: string, instructions?: string) {
  return [`Your name is ${name}.`, ...(duty ? [`Your role: ${duty}`] : []), ...(instructions ? [instructions] : [])].join("\n\n");
}
