import { observer } from "mobx-react-lite";
import { AgentNavigation as Navigation } from "../../../sdk/theme/@pinory/theme-ui/AgentNavigation";
import "../../../sdk/theme/@pinory/theme-ui/agent-navigation.css";
import { useUiText } from "../app/interface-messages";
import type { AgentWorkspaceController } from "../app/agent-workspace-controller";
import type { AgentPickerEntry } from "../app/agent-picker-entries";
import type { BotCard } from "../../shared/bots.ts";

export const AgentNavigation = observer(function AgentNavigation({ controller, onOpenAgent, onOpenBot, ...props }: {
  controller: AgentWorkspaceController; mobile: boolean; showProjects: boolean; projectName: string;
  openMenu?: "agents" | "projects"; onOpenMenu: (menu: "agents" | "projects") => void;
  entries: readonly AgentPickerEntry[]; activeKey: string;
  onOpenAgent?: () => void; onOpenBot?: (bot: BotCard) => void;
}) {
  return <Navigation {...props} projectId={controller.projectId} loading={controller.loading} text={useUiText()}
    entries={props.entries.map(entry => ({key:entry.key,name:entry.name,description:entry.description,
      bot:entry.bot ? {kind:entry.bot.kind} : undefined}))}
    onSelect={async key => {
      const entry = props.entries.find(item => item.key === key);
      if (!entry) return;
      if (entry.bot) return onOpenBot?.(entry.bot);
      if (entry.agent.id !== controller.activeId) await controller.select(entry.agent.id);
      onOpenAgent?.();
    }}/>;
});
