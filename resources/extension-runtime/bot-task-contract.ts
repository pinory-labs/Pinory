import { z } from "zod/v4";

export const defaultBotTaskMaximum = 30_000;

const plan = z.strictObject({
  title: z.string().trim().min(1).max(160),
  instruction: z.string().trim().min(1).max(4000),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
  zone: z.string().trim().min(1).max(100),
  sendAt: z.iso.datetime().nullable().optional(),
  enabled: z.boolean().optional(),
});
export const botTaskCommand = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list") }),
  z.strictObject({ action: z.literal("create"), plan }),
  z.strictObject({ action: z.literal("update"), id: z.uuid(), patch: plan.partial() }),
  z.strictObject({ action: z.literal("delete"), id: z.uuid() }),
]);
export type BotTaskManageRequest = z.infer<typeof botTaskCommand>;
export type BotTaskPort = {
  manage: (request: BotTaskManageRequest, signal?: AbortSignal) => Promise<unknown>;
};
