const brokerOnlyEnvironmentNames = new Set([
  "OP_SERVICE_ACCOUNT_TOKEN",
  "OP_CONNECT_TOKEN",
  "BW_SESSION",
  "INFISICAL_TOKEN",
  "VAULT_TOKEN"
]);

export function createMcpWorkerEnvironment(
  configuredEnv?: Record<string, string>,
  brokerEnv?: Record<string, string>
): Record<string, string> {
  for (const key of Object.keys(configuredEnv ?? {})) {
    if (isBrokerOnlyEnvironmentName(key)) {
      throw new Error(`MCP worker environment cannot contain Secret Provider credential: ${key}`);
    }
  }
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string" && !isBrokerOnlyEnvironmentName(key)) env[key] = value;
  }
  return { ...env, ...configuredEnv, ...brokerEnv };
}

export function isBrokerOnlyEnvironmentName(name: string): boolean {
  return brokerOnlyEnvironmentNames.has(name) || name.startsWith("PIAGENTUI_SECRET_BROKER_");
}
