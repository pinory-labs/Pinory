import { controlPlane } from '../control-plane/index.ts';
import { hostStateDir } from '../paths.ts';
import { ServiceAccounts } from './accounts.ts';
import { PlatformCredentials } from './credentials.ts';
import { clearAccountModelSource, useAccountModelSource } from './models.ts';

let accounts: ServiceAccounts | undefined;
let unsubscribe: (() => void) | undefined;
export function serviceAccounts(): ServiceAccounts {
  if (!accounts) { accounts = new ServiceAccounts(new PlatformCredentials(controlPlane().database, hostStateDir));
    accounts.clearExpiredOwners(); unsubscribe = controlPlane().identity.onRevoked(() => accounts?.clearExpiredOwners());
    useAccountModelSource(accounts); }
  return accounts;
}
export function closeServiceAccounts(): void { unsubscribe?.(); unsubscribe = undefined; accounts?.close(); accounts = undefined; clearAccountModelSource(); }
