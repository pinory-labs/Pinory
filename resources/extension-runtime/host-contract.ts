/** Framework-neutral domains. Transports carry these contracts without adding authority. */
export type RuntimeIdentity = { projectId: string; agentId?: string; sessionId?: string; scope?: "conversation" };
export type SessionHistoryQuery = { agentId: string; cursor?: string; limit?: number };
export type SessionHistoryPage = { entries: Array<{ id: string; revision: string; size: number }>; nextCursor?: string };
export type SessionHistoryRead = { agentId: string; sessionId: string; offset?: number; limit?: number };
export type SessionHistoryChunk = { text: string; offset: number; nextOffset: number; size: number; revision: string };

export const hostDomains = {
  runtime: "Invocation identity; no caller-supplied authority",
  sessions: "Registered project Agent history; bounded, on demand",
  files: "Project files, original shared files and stable references",
  collaboration: "Project-local work sessions",
  agent: "Agent execution and result lifecycle",
  ai: "Bounded model inference and native Pi snapshots",
  activity: "Work status and cancellation",
  background: "Scheduled work and receiver lifetimes",
  extensions: "Extension configuration and data changes",
  security: "Execution authority",
  interaction: "Explicit user input",
  secrets: "Credential broker",
  browser: "Browser sessions and display",
  channel: "Channel delivery",
  locks: "Short shared-resource leases",
} as const;
