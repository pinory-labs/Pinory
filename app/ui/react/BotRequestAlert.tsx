import { needsBotSourceModel } from "../app/bot-client.ts";
import { useUiText } from "../app/interface-messages";

export function BotRequestAlert({ error, openModel, className }: {
  error: string | Error;
  openModel?: () => void;
  className?: string;
}) {
  const text = useUiText();
  return <div className={className}>
    <p role="alert">{error instanceof Error ? error.message : error}</p>
    {openModel && needsBotSourceModel(error) && <button type="button" onClick={openModel}>{text("chooseSourceModel")}</button>}
  </div>;
}
