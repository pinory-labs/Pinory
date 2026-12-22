import { useEffect, useState } from "react";
import type { BotPushInbox } from "../../shared/bots.ts";
import { botApi, botApiUrl } from "../app/bot-client.ts";
import { currentInterfaceText } from "../app/interface-messages.ts";

export function useBotScheduledMessages(project: string, target: string, conversation: string | undefined, refresh: () => void) {
  const scope = JSON.stringify([project, target, conversation]);
  const [received, setReceived] = useState<{ scope: string; data: BotPushInbox }>();
  const [older, setOlder] = useState<{ scope: string; data: BotPushInbox }>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!conversation) return;
    const controller = new AbortController();
    let reading = false, invalidated = false;
    const read = async () => {
      if (reading) { invalidated = true; return; }
      reading = true;
      try {
        const data = await botApi<BotPushInbox>(project, `${target}/editions`, "GET", undefined, controller.signal, { conversationId: conversation });
        if (controller.signal.aborted) return;
        setReceived({ scope, data: { ...data, items: data.items.filter(item => item.conversationId === conversation) } });
      } catch { /* The normal conversation remains usable if scheduling is unavailable. */ }
      finally {
        reading = false;
        if (invalidated && !controller.signal.aborted) { invalidated = false; void read(); }
      }
    };
    const resume = () => {
      if (document.hidden) return;
      refresh();
      void read();
    };
    const events = new EventSource(botApiUrl(project, `${target}/conversation-plan-events/${conversation}`));
    events.addEventListener("edition", resume);
    void read();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    return () => {
      controller.abort(); events.close();
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
    };
  }, [project, target, conversation, refresh, scope]);
  const latest = received?.scope === scope ? received.data : undefined;
  const previous = older?.scope === scope ? older.data : undefined;
  const before = previous ? previous.before : latest?.before;
  const items = new Map([...(previous?.items ?? []), ...(latest?.items ?? [])].map(item => [item.id, item]));
  return { items: [...items.values()], more, error, loadEarlier: before && conversation ? async () => {
    if (more) return;
    setMore(true); setError("");
    try {
      const data = await botApi<BotPushInbox>(project, `${target}/editions`, "GET", undefined, undefined, { conversationId: conversation, before });
      setOlder({ scope, data: { ...data, items: [...(previous?.items ?? []), ...(latest?.items ?? []), ...data.items] } });
    } catch { setError(currentInterfaceText()("botPreviousPushesFailed")); }
    finally { setMore(false); }
  } : undefined };
}
