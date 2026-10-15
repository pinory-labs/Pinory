const brokerOnlyEnvironmentNames = new Set([
  "OP_SERVICE_ACCOUNT_TOKEN",
  "OP_CONNECT_TOKEN",
  "BW_SESSION",
  "INFISICAL_TOKEN",
  "VAULT_TOKEN"
]);

const inheritedEnvironmentNames = new Set([
  "PATH", "PATHEXT", "COMSPEC", "SystemRoot", "WINDIR", "TEMP", "TMP", "TMPDIR",
  "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "LANG", "LANGUAGE", "LC_ALL",
  "TERM", "TERM_PROGRAM", "CI", "NO_COLOR", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR", "PI_PACKAGE_DIR", "PINORY_RESOURCES_DIR",
  "PINORY_CACHE_DIR", "PINORY_HOME", "PINORY_RUNTIME_DIR", "PINORY_RUNTIME_HOME",
  "PINORY_MCP_PLAN_DIR", "PINORY_MODEL_CAPABILITY_KINDS",
  "COREPACK_HOME", "NPM_CONFIG_CACHE", "NPM_CONFIG_PREFIX",
  "NPM_CONFIG_STORE_DIR", "PNPM_STORE_DIR", "PIP_CACHE_DIR", "PYTHONNOUSERSITE", "PYTHONDONTWRITEBYTECODE", "PYTHONUNBUFFERED"
]);
const inheritedEnvironmentKeys = new Set([...inheritedEnvironmentNames].map(key => key.toUpperCase()));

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
    if (typeof value === "string" && inheritedEnvironmentKeys.has(key.toUpperCase()) && !isBrokerOnlyEnvironmentName(key)) env[key] = value;
  }
  return { ...env, ...configuredEnv, ...brokerEnv };
}

export function isBrokerOnlyEnvironmentName(name: string): boolean {
  return brokerOnlyEnvironmentNames.has(name.toUpperCase()) || /^PINORY_SECRET_BROKER_/i.test(name);
}
