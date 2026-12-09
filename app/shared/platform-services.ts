export type MarketSource = {
  id: string;
  name: string;
  url: string;
  issuer: string;
  resource: string;
  capabilities: string[];
};
export type AccountModel = {
  id: string;
  name: string;
  protocol: string;
  pricing?: unknown;
};
export type AccountModelCatalog = {
  apiBase: string | null;
  resource: string;
  items: AccountModel[];
  preferences: {
    selection: string[] | null;
    model_order: string[];
    default_model: string | null;
  };
  unitLabel?: string;
};
export type ServiceDirectory = {
  version: 1;
  issuer: string;
  subject: string;
  serviceId: string;
  name: string;
  revision: string;
  expiresAt: string;
  markets: MarketSource[];
  delegationDirectory?: string;
  models: null | {
    url: string;
    preferences: string;
    modelApiBase: string | null;
    modelResource: string;
  };
  delegations?: {
    id: string;
    name: string;
    issuer: string;
    purposes: string[];
    status?: "loading";
    error?: string;
    directory?: ServiceDirectory & {
      modelCatalog?: AccountModelCatalog | null;
    };
  }[];
};
export type ServiceAccount = {
  id: string;
  issuer: string;
  name: string;
  username: string;
  subject: string;
  state: "connected" | "expired" | "offline";
  error?: string;
  connectedAt: number;
  directory?: ServiceDirectory;
  modelCatalog?: AccountModelCatalog | null;
  modelError?: string;
  delegated?: { parentId: string; bindingId: string; purposes: string[] };
};
export type AccountConnection = {
  id: string;
  userCode: string;
  verificationUrl: string;
  expiresAt: number;
  interval: number;
};
export type AccountConnectionMode = "personal" | "managed";
export type AccountSystemStatus = {
  mode: AccountConnectionMode;
  canManageBinding: boolean;
  defaultAddress?: string;
  canManageDownloads?: boolean;
  connection?: { issuer: string; name: string };
  binding?: { issuer: string; name: string; active: boolean };
  accounts: ServiceAccount[];
};
