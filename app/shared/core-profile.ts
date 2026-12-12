import packageInfo from '../../package.json' with { type: 'json' };
import { APP_RUNTIME_PROFILES } from '../../resources/extension-runtime/app-runtime-contract.ts';
import { PINORY_HOST_API_VERSION } from '../../resources/extension-runtime/host-api-contract.ts';
import { PLATFORM_CAPABILITIES } from '../../resources/extension-runtime/platform-contract.ts';

/** Product capabilities only. Project permissions and device probes are never published. */
export const coreProfile = {
  schemaVersion: 1,
  pinoryVersion: packageInfo.version,
  hostApiVersion: PINORY_HOST_API_VERSION,
  viewContracts: APP_RUNTIME_PROFILES,
  platformCapabilities: PLATFORM_CAPABILITIES,
} as const;
