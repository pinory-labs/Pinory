import { botInheritsLocalVault, botSourceProjectIssue, type BotInvitationPage } from "../../shared/bots.ts";
import { BotAccountPlatform } from "./account-platform.ts";
import { hostedBotConfiguration } from "./configuration.ts";
import { ownedHostedBot } from "./hosted-owner.ts";
import { readBotDataAccess } from "./data-access.ts";
import { assertBotSourceProject } from "./failure.ts";

/** Access, listing and availability do not select what a Bot runs. */
export class HostedBotPublication {
  private readonly platform = new BotAccountPlatform();

  async invitations(project: string, id: string, after?: string): Promise<BotInvitationPage> {
    const { product, bot, source } = ownedHostedBot(project, id);
    const page = product ? await this.platform.invitations(product, after) : { state: "private" as const, items: [] };
    return { ...page, sourceProjectIssue: botSourceProjectIssue(source.executionMode),
      localVaultEnabled: botInheritsLocalVault(readBotDataAccess(bot.data_access)) };
  }
  async invite(project: string, id: string, email: string, enabled: boolean) {
    const { product: existing, bot, source } = ownedHostedBot(project, id);
    if (enabled) assertBotSourceProject(source);
    let product = existing;
    if (enabled && (!product || !bot.live_digest)) {
      const ready = await hostedBotConfiguration.initialize(project, id);
      if (!ready.configuration.activeDigest) throw new Error("Bot 还没有生效配置，请先应用运行配置。");
      product = ready.product;
    }
    if (!product) return;
    await this.platform.invite(product, email, enabled);
  }
  async listing(project: string, id: string, listed: boolean) {
    const { product, source } = ownedHostedBot(project, id);
    if (listed) assertBotSourceProject(source);
    if (!product) throw new Error("请先让 Bot 有一份生效的运行配置");
    await this.platform.listing(product, listed);
  }
  async service(project: string, id: string, action: "pause" | "resume" | "retire", reason: string, confirmRetirement?: true) {
    const { bot, repo, product, source } = ownedHostedBot(project, id);
    if (action === "resume") assertBotSourceProject(source);
    if (!product) throw new Error("此 Bot 尚未对外开放");
    await this.platform.service(product, action, reason, confirmRetirement);
    repo.serviceState(bot, action === "pause" ? "paused" : action === "resume" ? "live" : "retired");
  }
}
