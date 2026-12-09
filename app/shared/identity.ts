export const ownerPasswordMinLength = 6;

/** An external subject identifies the account internally and is not a profile name. */
export function externalAccountDisplayName(name: unknown, subject?: string): string {
  const value = typeof name === "string" ? name.trim() : "";
  return value === subject ? "" : value;
}

export type SessionClient = { userAgent: string; ipAddress: string };
export type LoginSessionInfo = SessionClient & { id: string; createdAt: number; expiresAt: number; lastActiveAt: number };

export type UserIdentity = Readonly<{
  instanceId: string;
  userId: string;
  provider: "local-owner" | "oidc";
  username: string;
  issuer?: string;
  subject?: string;
  projectIds?: readonly string[];
  ownedProjectIds?: readonly string[];
}>;

export type AuthStatus = {
  required: true;
  initialized: boolean;
  authenticated: boolean;
  setupCodeRequired: boolean;
  externalLogin?: { name: string; url: string; systemsUrl: string };
  loginMode?: 'personal' | 'managed';
  signedOut?: boolean;
  accountServices?: { personalBinding: boolean; systemSettings: boolean };
  onlineLogin?: { name: string; url: string };
  user?: UserIdentity;
  session?: { id: string; expiresAt: number };
};

export type ManagedLoginResult = "not-assigned" | "expired" | "denied" | "failed" | "returned";
