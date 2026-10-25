export type UserInputField = { id: string; label: string; type?: "text" | "password"; required?: boolean; maxLength?: number };
export type UserInputSpec = { title: string; message?: string; fields: UserInputField[]; timeoutMs?: number | null };
export type PendingUserInput = { id: string; projectId: string; extensionId: string; extensionKind: "app" | "plugin"; sessionId?: string; title: string; message?: string; fields: UserInputField[]; createdAt: string; expiresAt: string | null; collaboration?:import("./collaboration.ts").CollaborationSelection };
