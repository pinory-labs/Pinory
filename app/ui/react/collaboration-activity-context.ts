import { createContext } from "react";
import type { CollaborationState } from "../app/collaboration-controller";
import type { CollaborationActivity } from "../app/tool-activity";

/** One workspace owner supplies presentation data; tool rows never start polling. */
export const CollaborationActivityContext = createContext<CollaborationState & {
  agents: readonly { id: string; name: string }[];
  agentId?: string;
  sessionId: string;
  load: (activity: CollaborationActivity) => Promise<void>;
  close: (callId: string) => void;
  cancel: (callId: string, branchId: string) => Promise<void>;
} | null>(null);
