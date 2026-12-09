import type { IComputedValue } from "mobx";

/** Shared by the chat surface and its fallback approval presentation. */
export function workspaceChatVisible(view: { activeSettingsPage: unknown; hasWorkspaceContent: boolean; isExclusiveApp: boolean; exclusiveAgentPanel: boolean; rightPanelTab: string; isChatDrawerOpen: boolean }): boolean {
  return !view.activeSettingsPage && (!view.hasWorkspaceContent ? !view.isExclusiveApp
    : (!view.isExclusiveApp || view.exclusiveAgentPanel) && view.rightPanelTab === "chat" && view.isChatDrawerOpen);
}

/** Bind once, then let each observer track only the properties it renders. */
export function stateFields<T extends object, K extends keyof T>(state: T, keys: readonly K[]): Pick<T, K> {
  const target = {} as Pick<T, K>;
  for (const key of keys) Object.defineProperty(target, key, {
    enumerable: true, get: () => state[key], set: (value: T[K]) => { state[key] = value; },
  });
  return target;
}

export function readFields<T extends object, K extends keyof T>(read: () => T, keys: readonly K[]): Readonly<Pick<T, K>> {
  const target = {} as Pick<T, K>;
  for (const key of keys) Object.defineProperty(target, key, { enumerable: true, get: () => read()[key] });
  return target;
}

export function computedFields<T extends Record<string, IComputedValue<unknown>>>(values: T): { readonly [K in keyof T]: ReturnType<T[K]["get"]> } {
  const target = {} as { [K in keyof T]: ReturnType<T[K]["get"]> };
  for (const key of Object.keys(values)) Object.defineProperty(target, key, { enumerable: true, get: () => values[key].get() });
  return target;
}

type Intersect<T> = (T extends unknown ? (value: T) => void : never) extends ((value: infer U) => void) ? U : never;
/** Copy descriptors, preserving lazy reads and the original domain's setters. */
export function composeView<const T extends readonly object[]>(...parts: T): Intersect<T[number]> {
  const result = {};
  for (const part of parts) Object.defineProperties(result, Object.getOwnPropertyDescriptors(part));
  return result as Intersect<T[number]>;
}
