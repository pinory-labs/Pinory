import { language } from "./language";
import { useEffect, useState } from "react";
import type { BotTargetOption, BotTaskTarget } from "./types";

type Session = { id: string; title: string };

export function BotTaskTargetFields({ target, options, update, conversations }: {
  target: BotTaskTarget; options: BotTargetOption[]; update: (target: BotTaskTarget) => void;
  conversations: (product: string) => Promise<{ sessions: Session[] }>;
}) {
  const text = language.useText();
  const [loaded, setLoaded] = useState<{ product: string; sessions: Session[] }>(), [error, setError] = useState("");
  const { product, direction, destination } = target;
  const choices = options.filter(option => option.direction === direction);
  useEffect(() => {
    if (direction !== "send" || !product) return;
    let active = true;
    setError("");
    void conversations(product).then(page => { if (active) setLoaded({ product, sessions: page.sessions }); })
      .catch(error => { if (active) setError(error.message); });
    return () => { active = false; };
  }, [product, direction, conversations]);
  const sessions = loaded?.product === product ? loaded.sessions : [];
  const available = choices.find(choice => choice.product === product);
  return <>
    <label><strong>Bot</strong><select aria-label="Bot" value={product} onChange={event =>
      update({ ...target, product: event.target.value, destination: "", label: undefined })}>
      <option value="">{text("choose")}</option>
      {product && !available && <option value={product}>{text("currentBotUnavailable")}</option>}
      {choices.map(choice => <option key={choice.product} value={choice.product}>{choice.name}</option>)}
    </select></label>
    {direction === "send" ? <label><strong>{text("destinationConversation")}</strong><select aria-label={text("destinationConversation")} value={destination} disabled={!product}
      onChange={event => update({ ...target, destination: event.target.value === "new" ? crypto.randomUUID() : event.target.value,
        label: event.target.value === "new" ? undefined : sessions.find(session => session.id === event.target.value)?.title })}>
      <option value="">{text("choose")}</option>
      {destination && !sessions.some(session => session.id === destination) &&
        <option value={destination}>{target.label ?? text("newConversation")}</option>}
      <option value="new">{text("createConversation")}</option>
      {sessions.map(session => <option key={session.id} value={session.id}>{session.title}</option>)}
    </select>{error && <small role="alert">{error}</small>}</label>
      : <label><strong>{text("recipientAndConversation")}</strong><input value={destination} placeholder={text("pasteConversationAddress")}
        onChange={event => update({ ...target, destination: event.target.value.trim(), label: undefined })} />
        {target.label && <small>{target.label}</small>}</label>}
    {direction === "send" && available && !available.free && <label><strong>{text("runAllowance")}</strong>
      <input type="number" min={1} max={1e12} value={Number.isFinite(target.maximum) ? target.maximum : ""}
        onChange={event => update({ ...target, maximum: event.target.valueAsNumber })} /></label>}
    <label><strong>{text("enable")}</strong><select value={String(target.enabled)}
      onChange={event => update({ ...target, enabled: event.target.value === "true" })}>
      <option value="true">{text("enable")}</option><option value="false">{text("pause")}</option>
    </select></label>
  </>;
}
