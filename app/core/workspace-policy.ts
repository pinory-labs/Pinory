import type { BotHostingStatus, WorkspaceShellPolicy } from "../shared/agents.ts";
import { controlPlane } from "./control-plane/index.ts";
import { hostConnection } from "./platform/hosts.ts";

function hostingStatus(managed: boolean): BotHostingStatus {
  if (!managed || process.env.PINORY_DEPLOYMENT_KIND === "personal-local") return "local";
  if (process.env.PINORY_BOTS_HOSTING === "0") return "disabled";
  const host = hostConnection();
  const connection = host.summary();
  if (!connection || connection.releasing) return "local";
  const deployment = process.env.PINORY_DEPLOYMENT_KIND;
  const explicitlyHosted = process.env.PINORY_BOTS_HOSTING === "1" && (deployment === "cloud" || deployment === "enterprise");
  const hostname = new URL(connection.baseUrl).hostname.replace(/\.$/, "");
  if (!explicitlyHosted && (hostname === "localhost" || hostname.endsWith(".localhost") ||
      hostname.startsWith("127.") && /^\d+(?:\.\d+){3}$/.test(hostname) || hostname === "[::1]")) return "loopback";
  const approval = host.botHostingStatus(connection);
  if (approval === "approved" || approval === "legacy" && explicitlyHosted) return "ready";
  return approval ?? "pending";
}

/** Deployment configuration is host-owned; project files and URL arguments cannot change it. */
export function workspaceShellPolicy(): WorkspaceShellPolicy {
  const value = process.env.PINORY_DEPLOYMENT_KIND;
  const identity = controlPlane().identity;
  const managed = identity.managed;
  const deploymentKind =
    value === "enterprise" || value === "cloud"
      ? value
      : managed
        ? "enterprise"
        : "personal-local";
  const botHostingStatus = hostingStatus(managed);
  const hostedBots = botHostingStatus === "ready";
  const authorBots = ["ready", "unapproved", "pending", "loopback", "legacy"].includes(botHostingStatus);
  const privateBots = authorBots || (process.env.PINORY_BOTS_PREVIEW !== "0" &&
    (managed || deploymentKind === "personal-local"));
  return {
    deploymentKind,
    projectNavigation:
      deploymentKind === "personal-local" ? "local-picker" : "managed",
    botHostingStatus,
    ...(managed || identity.binding() ? { externalBots: true } : {}),
    ...(privateBots ? { privateBots: true } : {}),
    ...(authorBots ? { authorBots: true } : {}),
    ...(hostedBots ? { hostedBots: true } : {}),
  };
}
