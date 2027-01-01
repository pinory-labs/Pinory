import { z } from "zod";
import { controlPlane } from "../control-plane/index.ts";
import { workspaceShellPolicy } from "../workspace-policy.ts";
import { BotAccountPlatform, productRef } from "./account-platform.ts";
import { BotInvocationTransport } from "./invocation.ts";
import { BotRepository, digest } from "./repository.ts";
import { ownedHostedBot } from "./hosted-owner.ts";
import { currentRequestIdentity } from "../request-identity.ts";

const save = z.strictObject({
  id: z.uuid(), title: z.string().trim().min(1).max(160), direction: z.enum(["send", "push"]),
  product: productRef, destination: z.uuid(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().max(100), sendAt: z.iso.datetime().optional(),
  instruction: z.string().trim().min(1).max(4000), maximum: z.number().int().min(1).max(1e12), enabled: z.boolean(),
});
export const deliveryScheduleCommand = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({ action: z.literal("conversations"), product: productRef }),
  z.object({ action: z.literal("save"), task: save }),
  z.object({ action: z.literal("change"), id: z.uuid(), enabled: z.boolean().optional() }),
]);
const accounts = new BotAccountPlatform(), invocation = new BotInvocationTransport();

/** Account-backed plans use the caller's own account and current project. */
export async function taskCatalog(projectId: string, input: z.infer<typeof deliveryScheduleCommand>, signal?: AbortSignal) {
  const policy = workspaceShellPolicy();
  if (!policy.externalBots && !policy.hostedBots) {
    if (input.action === "list") return { enabled: false, targets: [], tasks: [], runs: [] };
    throw new Error("请关联账号系统后再设置 Bot 任务");
  }
  const plane = controlPlane(), actor = currentRequestIdentity();
  const scope = digest([plane.identity.instanceId, projectId]);
  const pushTargets = () => policy.hostedBots && actor?.provider === "oidc"
    ? new BotRepository(plane.database).hostedTaskTargets(projectId, actor.userId) : [];
  const externalTargets = async () => (await accounts.directory(undefined, signal)).filter(row =>
    row.shortcut && row.service_state === "live" && (row.source === "purchase" || row.accepted_at));
  if (input.action === "list") {
    const [records, directory] = await Promise.allSettled([accounts.taskCatalog(scope, "GET", undefined, signal), externalTargets()]);
    signal?.throwIfAborted();
    const authored = pushTargets();
    return { enabled: true,
      targets: [
        ...(directory.status === "fulfilled" ? directory.value.map(bot =>
          ({ product: bot.id, name: bot.name, direction: "send", free: bot.source === "invitation" })) : []),
        ...authored.map(bot => ({ product: bot.product, name: bot.name, direction: "send", free: true })),
        ...authored.map(bot => ({ product: bot.product, name: bot.name, direction: "push", free: true })),
      ],
      tasks: records.status === "fulfilled" ? records.value.tasks : [],
      runs: records.status === "fulfilled" ? records.value.runs : [],
      warning: records.status === "rejected" || directory.status === "rejected" ? "暂时无法读取账号里的 Bot 任务。" : undefined,
    };
  }
  if (input.action === "change") return accounts.taskCatalog(scope, "POST", { id: input.id, enabled: input.enabled });
  if (input.action === "conversations") {
    accounts.assertVisible(input.product);
    const [history, destinations] = await Promise.all([
      invocation.run(input.product, { operation: "read", view: "conversations" }),
      accounts.deliveryDestinations(input.product),
    ]);
    const page = history as import("../../shared/bots.ts").BotSessionPage;
    const sessions = new Map(page.sessions.map(item => [item.id, item]));
    for (const address of destinations)
      if (!sessions.has(address.id)) sessions.set(address.id, { id: address.id, title: "Bot 会话", updatedAt: Date.parse(address.updatedAt) });
    return { ...page, sessions: [...sessions.values()].sort((a, b) => b.updatedAt - a.updatedAt) };
  }
  const task = input.task;
  if (task.direction === "push") {
    const bot = pushTargets().find(entry => entry.product === task.product);
    if (!bot) throw new Error("只能设置本项目中由你发布的 Bot");
    ownedHostedBot(projectId, bot.id);
    return accounts.taskCatalog(scope, "PUT", { ...task, freeOnly: true });
  }
  const own = pushTargets().find(entry => entry.product === task.product);
  if (own) {
    ownedHostedBot(projectId, own.id);
    return accounts.taskCatalog(scope, "PUT", { ...task, freeOnly: true, maximum: 1 });
  }
  const bot = (await externalTargets()).find(entry => entry.id === task.product);
  if (!bot) throw new Error("此 Bot 暂不可用");
  return accounts.taskCatalog(scope, "PUT", { ...task, freeOnly: bot.source === "invitation",
    maximum: bot.source === "invitation" ? 1 : task.maximum });
}
