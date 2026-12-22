import { ConversationList, type ConversationListProps } from "../../../sdk/theme/@pinory/theme-ui/ConversationList";
import type { Session } from "../app/types";
import { useUiText } from "../app/interface-messages";
import { sessionDescription } from "../app/workspace-message-format";

export type SessionListProps = ConversationListProps<Session>;

export function SessionList(props: SessionListProps) {
  return <ConversationList {...props} text={useUiText()} describe={sessionDescription} />;
}
