export const ownerPasswordMinLength = 6;

export type UserIdentity = Readonly<{
  instanceId: string;
  userId: string;
  provider: "local-owner";
  username: string;
}>;

export type AuthStatus = {
  required: true;
  initialized: boolean;
  authenticated: boolean;
  setupCodeRequired: boolean;
  user?: UserIdentity;
  session?: { id: string; expiresAt: number };
};
