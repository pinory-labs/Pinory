export const ownerPasswordMinLength = 6;

/** An external subject identifies the account internally and is not a profile name. */
export function externalAccountDisplayName(name: unknown, subject?: string): string {
  const value = typeof name === "string" ? name.trim() : "";
  return value === subject ? "" : value;
}

export type SessionClient = { userAgent: string; ipAddress: string };
export type LoginSessionInfo = SessionClient & { id: string; createdAt: number; expiresAt: number; lastActiveAt: number };

export type AssignedApp = { projectId: string; key: string; source: string; label: string; agent: boolean; position: number; until?: number };
export type Delivery = { revision: string; apps: AssignedApp[] };
export type ManagedAccess = {
  validUntil?: number;
  brandId?: string;
  brandRevision?: string;
  delivery?: Delivery;
};

export type UserIdentity = Readonly<{
  instanceId: string;
  userId: string;
  provider: "local-owner" | "oidc";
  username: string;
  issuer?: string;
  subject?: string;
  projectIds?: readonly string[];
  ownedProjectIds?: readonly string[];
  access?: ManagedAccess;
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
  managedAccess?: { restricted: boolean; brandRevision?: string; validUntil?: number };
};

export type ManagedLoginResult = "not-assigned" | "expired" | "denied" | "failed" | "returned";
