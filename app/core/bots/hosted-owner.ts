import { controlPlane } from "../control-plane/index.ts";
import { currentRequestIdentity } from "../request-identity.ts";
import { workspaceShellPolicy } from "../workspace-policy.ts";
import { hostConnection } from "../platform/hosts.ts";
import { BotRepository } from "./repository.ts";

export function ownedHostedBot(project: string, id: string) {
  const plane = controlPlane(), identity = currentRequestIdentity(), host = hostConnection().summary();
  if (!workspaceShellPolicy().hostedBots || !host || host.releasing ||
      identity?.provider !== "oidc" || identity.issuer !== host.issuer || !identity.subject)
    throw new Error("此 Pinory 未开放 Bot 云端服务");
  plane.identity.assertAuthority(identity);
  const repo = new BotRepository(plane.database);
  const source = plane.projects.find(project), bot = repo.owned(project, id, identity.userId);
  if (!source || !bot) throw new Error("找不到 Bot 或来源项目");
  return { host, identity, source, repo, bot, product: repo.product(bot) };
}
