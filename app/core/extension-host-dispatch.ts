import type { PinoryHostApi } from "./extension-host-api.ts";
/** Ordinary JSON calls have one binding across Worker and public HTTP. Only
 * transport-owned streams, process handles and execution paths stay in adapters.
 * Authorization always lives in PinoryHostApi, never in a transport registry. */
type Handler=(api:PinoryHostApi,value:any)=>unknown;
const methods:Record<string,Handler>={
  "services.list": (api, value) => {
    const options = {
      ...(value?.awaitDelegations === true && { awaitDelegations: true, retryDelegations: value.retryDelegations === true }),
      ...(value?.refresh === true && { refresh: true }),
      ...(value?.withStatus === true && { withStatus: true }),
    };
    return Object.keys(options).length ? api.services.list(options) : api.services.list();
  },
  "services.authorization": (api, value) => api.services.authorization(value),
  "services.packages": (api, value) => api.services.packages(value),
  "services.request": (api, value) => api.services.request(value),
  "runtime.context":(api)=>api.runtime.context(),
  "files.sources":(api,value)=>api.files.sources(value),
  "sessions.list":(api,value)=>api.sessions.list(value),
  "sessions.read":(api,value)=>api.sessions.read(value),
  "collaboration.start":(api,value)=>api.collaboration.start(value),
  "collaboration.read":(api,value)=>api.collaboration.read(value.taskId),
  "collaboration.dispatch":(api,value)=>api.collaboration.dispatch(value.taskId,value.assignments),
  "collaboration.wait":(api,value)=>api.collaboration.wait(value.taskId,value.branchIds),
  "collaboration.cancel":(api,value)=>api.collaboration.cancel(value.taskId,value.branchId),
  "platform.capabilities":(api)=>api.capabilities(),
  "activity.list":(api)=>api.activity.list(),
  "activity.read":(api,value)=>api.activity.markRead(value.key),
  "activity.cancel":(api,value)=>api.activity.cancel(value.key),
  "background.schedule":(api,value)=>api.background.schedule(value),
  "background.cancel":(api,value)=>api.background.cancel(value),
  "background.bindAccount":(api,value)=>api.background.bindAccount(value),
  "background.unbindAccount":(api,value)=>api.background.unbindAccount(value),
  "agent.list":(api)=>api.agent.list(),
  "agent.capture":(api,value)=>api.agent.capture(value),
  "agent.release":(api,value)=>api.agent.release(value.originId),
  "agent.read":(api,value)=>api.agent.read(value.requestId),
  "agent.cancel":(api,value)=>api.agent.cancel(value.requestId),
  "ai.capture":(api,value)=>api.ai.capture(value),
  "browser.openDisplay":(api,value)=>api.browser.openDisplay(value.ticket),
  "browser.readDisplay":(api,value)=>api.browser.readDisplay(value.id),
  "browser.writeDisplay":(api,value)=>api.browser.writeDisplay(value.id,value.data),
  "browser.closeDisplay":(api,value)=>api.browser.closeDisplay(value.id),
  "data.changed":(api,value)=>api.extensions.notifyDataChanged(value),
};
export const sharedHostMethodNames: readonly string[] = Object.freeze(Object.keys(methods));
export function sharedHostMethod(method:string):Handler|undefined {
  return Object.hasOwn(methods,method)?methods[method]:undefined;
}
