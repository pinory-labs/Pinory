/**
 * The stdio Secret Broker tunnel is reserved for the Core-owned browser
 * Worker. Runner ownership by itself is not a transport selection.
 */
export function usesSecretBrokerHostTransport(env = process.env) {
  return env?.PINORY_SECRET_BROKER_TRANSPORT === "stdio";
}
