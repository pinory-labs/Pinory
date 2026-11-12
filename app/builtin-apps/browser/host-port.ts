import { installBrowserService } from "../../core/browser-service-port.ts";
import { currentSecurityContext } from "../../core/security/context.ts";
import { revokeBrowserPlugin, stopBrowserServices } from "./service.ts";

export function installBuiltinBrowserService(): void {
  installBrowserService({
    stop: stopBrowserServices, revoke: revokeBrowserPlugin,
    forExtension(projectDir, extensionId, extensionKind) {
      return {
        call: async (name, args, callOptions) => {
          const { browserCall } = await import("./service.ts");
          const context = currentSecurityContext();
          if (callOptions?.sessionId && context?.sessionId && callOptions.sessionId !== context.sessionId) throw new Error("Browser call belongs to another session");
          return browserCall(projectDir, name, args, { extensionId: extensionId, extensionKind, sessionId: context?.sessionId ?? callOptions?.sessionId, taskId: callOptions?.taskId ?? context?.taskId }, { signal: callOptions?.signal ?? context?.signal, onprogress: callOptions?.onprogress });
        },
        panel: async (action, viewerId, payload, callOptions) => {
          const { browserPanel } = await import("./panel.ts");
          return browserPanel(projectDir, { extensionId: extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, action, viewerId, payload, callOptions?.signal ?? currentSecurityContext()?.signal);
        },
        openDisplay: async ticket => {
          const { openBrowserDisplay } = await import("./panel.ts");
          return openBrowserDisplay(projectDir, { extensionId: extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, ticket, currentSecurityContext()?.signal);
        },
        readDisplay: async id => {
          const { readBrowserDisplay } = await import("./panel.ts");
          return readBrowserDisplay(projectDir, { extensionId: extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id, currentSecurityContext()?.signal);
        },
        writeDisplay: async (id, data) => {
          const { writeBrowserDisplay } = await import("./panel.ts");
          await writeBrowserDisplay(projectDir, { extensionId: extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id, data, currentSecurityContext()?.signal);
        },
        closeDisplay: async id => {
          const { closeBrowserDisplay } = await import("./panel.ts");
          closeBrowserDisplay(projectDir, { extensionId: extensionId, extensionKind, connectionId: currentSecurityContext()?.appConnectionId }, id);
        }
      };
    }
  });
}
