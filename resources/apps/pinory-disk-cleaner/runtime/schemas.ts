import { z } from "zod/v4";

export const rootSchema = z.object({ roots: z.array(z.string().min(1)).min(1).max(20), ruleIds: z.array(z.string()).optional() });
export const readSchema = z.object({ planId: z.string().optional(), offset: z.number().int().min(0).optional(), limit: z.number().int().min(1).max(500).optional() });
export const cleanSchema = z.object({ planId: z.string().min(1), selectionMode: z.enum(["none", "default", "all", "explicit"]), findingIds: z.array(z.string()).max(50000).optional(), excludedFindingIds: z.array(z.string()).max(50000).optional(), confirmation: z.literal("确认清理") });
export const ruleSchema = z.object({ id: z.string().optional(), name: z.string().min(1).max(120), description: z.string().min(1).max(500), category: z.string().max(80).optional(), risk: z.enum(["safe", "review", "data"]).optional(), enabled: z.boolean().optional(), condition: z.object({ type: z.enum(["pathContains", "extension", "largeUnknown"]), patterns: z.array(z.string()).optional(), extensions: z.array(z.string()).optional(), minBytes: z.number().optional() }), aiAnalysis: z.object({ enabled: z.boolean(), instruction: z.string() }).optional() });
export const toggleSchema = z.object({ id: z.string(), enabled: z.boolean() });
