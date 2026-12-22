import { useEffect, useState } from "react";
import type { BotCard, BotProfilePatch } from "../../shared/bots.ts";
import { botApi, botTargetPath } from "../app/bot-client.ts";
import { currentInterfaceText } from "../app/interface-messages.ts";

type ExternalEntry = { id: string; name: string; summary: string; service_state: BotCard["state"];
  base_url?: string | null;
  unavailable_reason?: BotCard["unavailableReason"] | null;
  source: "invitation" | "purchase"; accepted_at: string | null; pending_invitation?: boolean; nameOverride?: string; dutyOverride?: string; shortcut?: boolean };
const externalCard = (bot: ExternalEntry): BotCard => ({
  id: bot.id, product: bot.id, name: bot.name, description: bot.summary, nameOverride: bot.nameOverride,
  dutyOverride: bot.dutyOverride, kind: "external", shortcut: bot.shortcut !== false,
  state: bot.service_state, unavailableReason: bot.unavailable_reason ?? undefined, sourceDetached: bot.base_url === null && bot.service_state === "retired",
  invitationPending: bot.service_state !== "retired" && bot.source === "invitation" && !bot.accepted_at, freeInvitation: bot.source === "invitation",
  optionalInvitation: bot.source === "purchase" && bot.pending_invitation,
});

async function resolveExternalBot(project: string, product: string, signal: AbortSignal) {
  const { bots } = await botApi<{ bots: ExternalEntry[] }>(project, "/external", "GET", undefined, signal, { product });
  const entry = bots.find(bot => bot.id === product);
  return entry && externalCard(entry);
}
type Directory = { scope: string; own: BotCard[]; external: BotCard[]; ownLoaded: boolean; externalLoaded: boolean; sourceProjectIssue?: string; errors: string[] };

export function useBotDirectory(project: string, user: string | undefined, ownEnabled: boolean, externalEnabled: boolean, hostingEnabled: boolean,
  activeExternalId?: string) {
  const scope = JSON.stringify([project, user, ownEnabled, externalEnabled]);
  const empty = (): Directory => ({ scope, own: [], external: [], ownLoaded: false, externalLoaded: false, errors: [] });
  const [stored, setStored] = useState<Directory>(empty);
  const [resolvedExternal, setResolvedExternal] = useState<{ key: string; reload: number; bot?: BotCard }>();
  const [reload, setReload] = useState(0);
  const current = stored.scope === scope ? stored : empty();
  const update = (action: (value: Directory) => Directory) => setStored(value => value.scope === scope ? action(value) : value);
  useEffect(() => {
    setStored(value => value.scope === scope ? { ...value, errors: [] } : empty());
    if (!project || (!ownEnabled && !externalEnabled)) return;
    const controller = new AbortController();
    const apply = (action: (value: Directory) => Directory) => { if (!controller.signal.aborted) update(action); };
    if (ownEnabled) void botApi<{ bots: BotCard[]; sourceProjectIssue?: string }>(project, "", "GET", undefined, controller.signal)
      .then(value => apply(items => ({ ...items, own: value.bots, sourceProjectIssue: value.sourceProjectIssue, ownLoaded: true })))
      .catch(() => apply(items => ({ ...items, errors: [...items.errors, currentInterfaceText()("botPersonalUnavailable")] })));
    if (externalEnabled) void botApi<{ bots: ExternalEntry[] }>(project, "/external", "GET", undefined, controller.signal)
      .then(value => apply(items => ({ ...items, externalLoaded: true, external: value.bots.map(externalCard) })))
      .catch(() => apply(items => ({ ...items, errors: [...items.errors, currentInterfaceText()("botExternalUnavailable")] })));
    return () => controller.abort();
  }, [scope, reload]);
  useEffect(() => {
    if (!externalEnabled) return;
    const refresh = () => setReload(value => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [externalEnabled]);
  const activeMissing = Boolean(activeExternalId && current.externalLoaded && !current.external.some(item => item.id === activeExternalId));
  const activeKey = JSON.stringify([scope, activeExternalId]);
  const activeExternal = activeMissing && resolvedExternal?.key === activeKey ? resolvedExternal : undefined;
  const activeChecked = activeExternal?.reload === reload;
  const lookupExternal = async (product: string, signal: AbortSignal) => {
    const bot = await resolveExternalBot(project, product, signal);
    if (!signal.aborted) setResolvedExternal({ key: JSON.stringify([scope, product]), reload, bot });
    return bot;
  };
  useEffect(() => {
    if (!externalEnabled || !activeExternalId || !activeMissing || activeChecked) return;
    const controller = new AbortController();
    void lookupExternal(activeExternalId, controller.signal)
      .catch(() => { /* A transient lookup failure does not revoke the selected conversation. */ });
    return () => controller.abort();
  }, [activeMissing, activeKey, activeChecked, reload]);

  const save = (bot: BotCard) => {
    const key = bot.kind === "own" ? "own" : "external";
    update(value => ({ ...value, [key]: value[key].some(item => item.id === bot.id)
      ? value[key].map(item => item.id === bot.id ? bot : item) : [...value[key], bot] }));
    return bot;
  };
  const updateProfile = async (bot: BotCard, patch: BotProfilePatch) => {
    const path = botTargetPath(bot);
    if (bot.kind === "own") return save((await botApi<{ bot: BotCard }>(project, `${path}/profile`, "PATCH", patch)).bot);
    const { name, description, nameOverride, dutyOverride } = await botApi<
      Pick<BotCard, "name" | "description" | "nameOverride" | "dutyOverride">
    >(project, path, "PATCH", patch);
    return save({ ...bot, name, description, nameOverride, dutyOverride });
  };
  const creationIssue = hostingEnabled ? current.sourceProjectIssue : undefined;
  return {
    ...current, activeExternal, lookupExternal, ownEnabled, externalEnabled, hostingEnabled, creationIssue, canCreate: hostingEnabled && !creationIssue,
    refresh: () => setReload(value => value + 1),
    accepted: (bot: BotCard) => { save({ ...bot, invitationPending: false, optionalInvitation: false, freeInvitation: true }); },
    create: async (agentId: string, contextBudget?: number) => {
      const { bot } = await botApi<{ bot: BotCard }>(project, "", "POST", { agentId, shortcut: true, contextBudget });
      return save(bot);
    },
    remove: async (bot: BotCard) => {
      const { archived } = await botApi<{ archived?: boolean }>(project, botTargetPath(bot), "DELETE");
      if (bot.kind === "external" && bot.state === "retired") update(value => ({ ...value, external: value.external.filter(item => item.id !== bot.id) }));
      else if (bot.kind === "external") save({ ...bot, shortcut: false });
      else if (archived) save({ ...bot, shortcut: false });
      else update(value => ({ ...value, own: value.own.filter(item => item.id !== bot.id) }));
      setReload(value => value + 1);
      return { deleted: bot.kind === "external" ? bot.state === "retired" : !archived };
    },
    restore: async (bot: BotCard) => {
      const path = botTargetPath(bot);
      if (bot.kind === "own") return save((await botApi<{ bot: BotCard }>(project, path, "PATCH", { shortcut: true })).bot);
      await botApi(project, path, "PUT");
      setReload(value => value + 1);
      return save({ ...bot, shortcut: true });
    },
    updateProfile,
    rename: (bot: BotCard, name: string) => updateProfile(bot, { name }),
  };
}

export type BotDirectory = ReturnType<typeof useBotDirectory>;
