import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createBashToolDefinition, createEditToolDefinition, createFindToolDefinition, createGrepToolDefinition,
  createLsToolDefinition, createReadToolDefinition, createWriteToolDefinition } from "../pi-tools.ts";
import { botWorkRoot } from "./storage-paths.ts";

type BashOperations = NonNullable<Parameters<typeof createBashToolDefinition>[1]>["operations"];

/** The model sees the same Pi definitions before and after starting the task. */
export function botWorkspaceTools(operations?: BashOperations) {
  const readable = "/workspace";
  return [createReadToolDefinition(readable), createWriteToolDefinition(botWorkRoot), createEditToolDefinition(botWorkRoot),
    createBashToolDefinition(botWorkRoot, { exposeSessionEnvironment: false, operations }), createGrepToolDefinition(readable),
    createFindToolDefinition(readable), createLsToolDefinition(readable)].map(tool => {
    const { renderCall, renderResult, prepareArguments, ...definition } = tool;
    return definition as ToolDefinition;
  });
}
