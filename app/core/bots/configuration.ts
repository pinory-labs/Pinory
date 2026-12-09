import {
  botInheritsLocalVault,
  botSourceProjectIssue,
  type BotConfiguration,
  type BotConfigurationView,
} from "../../shared/bots.ts";
import { readProjectAgent } from "../project-agents.ts";
import { BotAccountPlatform } from "./account-platform.ts";
import { ownedHostedBot } from "./hosted-owner.ts";
import { digest, type BotVersion } from "./repository.ts";
import { botCapabilityIssues } from "./capabilities.ts";
import { readBotDataAccess } from "./data-access.ts";
import { assertBotSourceProject, BotSourceModelError } from "./failure.ts";
import { botSourceReadiness } from "./source-readiness.ts";

const initial: BotConfiguration = {
  state: "private",
  activeDigest: null,
  pendingDigest: null,
};

function accountManagementUrl(issuer: string, product: string, page: "app-plans" | "market-publications") {
  const url = new URL("/", issuer);
  url.search = new URLSearchParams({ page, kind: "bot", productId: product }).toString();
  return url.href;
}

function accountManagementLinks(issuer: string, product: string) {
  return {
    marketManagementUrl: accountManagementUrl(issuer, product, "market-publications"),
    planManagementUrl: accountManagementUrl(issuer, product, "app-plans"),
  };
}

/** The account system records the active release; the source host keeps its immutable bytes. */
class HostedBotConfiguration {
  private readonly platform = new BotAccountPlatform();
  private readonly applying = new Set<string>();

  async inspect(project: string, id: string): Promise<BotConfigurationView> {
    const owner = ownedHostedBot(project, id);
    const { bot, source, host, product } = owner;
    const agent = readProjectAgent(source.path, bot.agent_id);
    if (!agent) throw new Error("找不到来源 Agent");
    const sourceProjectIssue = botSourceProjectIssue(source.executionMode);
    const capabilityIssues = sourceProjectIssue ? [] : botCapabilityIssues(source.path, agent.extensions);
    let sourceModelIssue: string | undefined;
    if (!sourceProjectIssue) {
      try {
        const { resolveBotAgentProfile } = await import("./model-runtime.ts");
        await resolveBotAgentProfile(source.path, agent, bot);
      } catch (error) {
        if (!(error instanceof BotSourceModelError)) throw error;
        sourceModelIssue = error.message;
      }
    }
    const configuration = await this.details(owner);
    return {
      ...configuration,
      capabilityIssues,
      sourceProjectIssue,
      sourceModelIssue,
      localVaultEnabled: botInheritsLocalVault(readBotDataAccess(bot.data_access)),
      ...(product ? accountManagementLinks(host.issuer, product) : {}),
    };
  }

  private async details(owner: ReturnType<typeof ownedHostedBot>): Promise<BotConfiguration> {
    const { repo, bot, product } = owner;
    if (!product) return initial;
    const configuration = await this.platform.configuration(product);
    repo.observeConfiguration(bot, configuration);
    return configuration;
  }

  async initialize(project: string, id: string) {
    const owner = ownedHostedBot(project, id);
    const { product } = owner;
    return product
      ? { product, configuration: await this.details(owner) }
      : this.apply(project, id);
  }

  async apply(project: string, id: string) {
    const owner = ownedHostedBot(project, id);
    assertBotSourceProject(owner.source);
    if (this.applying.has(id)) throw new Error("正在应用 Bot 配置，请稍后重试");
    this.applying.add(id);
    try {
      const { bot, source, repo, host, identity } = owner;
      const agent = readProjectAgent(source.path, bot.agent_id);
      if (!agent) throw new Error("找不到来源 Agent");
      const prepared = await (
        await import("./model-runtime.ts")
      ).prepareBotVersion(source.path, agent, bot);
      const current = ownedHostedBot(project, id);
      assertBotSourceProject(current.source);
      const currentAgent = readProjectAgent(source.path, bot.agent_id);
      if (
        current.identity.userId !== identity.userId ||
        current.source.path !== source.path ||
        current.bot.duty !== bot.duty ||
        current.bot.context_budget !== bot.context_budget ||
        current.bot.name_override !== bot.name_override ||
        current.bot.data_access !== bot.data_access ||
        !currentAgent ||
        digest(currentAgent) !== digest(agent)
      )
        throw new Error("Bot 配置已改变，请重新应用");
      const version: BotVersion = prepared;
      const hash = repo.storeHostedConfiguration(current.bot, version);
      const result = await this.platform.applyConfiguration({
        botId: id,
        project,
        digest: hash,
        title: version.name,
        summary: version.description,
      });
      repo.bindProduct(current.bot, result.product);
      repo.observeConfiguration(current.bot, result.configuration);
      botSourceReadiness.forget(result.product);
      botSourceReadiness.invalidate(project);
      return {
        ...result,
        ...accountManagementLinks(host.issuer, result.product),
      };
    } finally {
      this.applying.delete(id);
    }
  }
}

export const hostedBotConfiguration = new HostedBotConfiguration();
