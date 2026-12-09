import {
  createAgentSessionFromServices, createAgentSessionServices,
  type AgentSession, type CreateAgentSessionFromServicesOptions, type CreateAgentSessionServicesOptions,
} from "@earendil-works/pi-coding-agent";

/**
 * Prepare the native session, then let the caller select its model, history and
 * workspace tools from the loaded resources. Only workspace adapters supply I/O.
 */
export async function prepareAgentSession(options: CreateAgentSessionServicesOptions) {
  const services = await createAgentSessionServices(options);
  return {
    services,
    async open(options: Omit<CreateAgentSessionFromServicesOptions, "services">,
      configure?: (session: AgentSession) => void | Promise<void>) {
      const { session } = await createAgentSessionFromServices({ ...options, services });
      try {
        await configure?.(session);
        await session.bindExtensions({});
        return session;
      } catch (error) {
        session.dispose();
        throw error;
      }
    },
  };
}
