import { AsyncLocalStorage } from "node:async_hooks";
import type { PinoryHostApi } from "../extension-host-api.ts";
const apis = new AsyncLocalStorage<PinoryHostApi>();
export const currentWorkerHostApi = () => apis.getStore();
export function withWorkerHostApi<T>(api: PinoryHostApi, run: () => T): T { return apis.run(api, run); }
