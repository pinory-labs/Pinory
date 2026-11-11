import { after } from "node:test";

// Close the shared host database before individual suites remove their homes.
// Import lazily because suites choose their PINORY_HOME before loading Core.
after(async () => {
  const { closeControlPlane } = await import("../../app/core/control-plane/index.ts");
  const { closeAgentStates } = await import("../../app/core/agent-state.ts");
  closeAgentStates();
  closeControlPlane();
});
