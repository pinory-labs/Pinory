import { useUiText } from "../app/interface-messages";
export type ExtensionSettingsSummaryProps = {
  kind: "app" | "plugin";
  id: string;
  description?: string;
  displayPath: string;
  skills: string[];
};

export function ExtensionSettingsSummary(props: ExtensionSettingsSummaryProps) {
  const text = useUiText();
  return <div className="extension-summary">
    {props.description && <p>{props.description}</p>}
    <div className="list-row"><strong>{text("configLocation")}</strong><span>.pi/settings.json · {props.kind === "app" ? "apps" : "plugins"}.entries.{props.id}.config</span></div>
    <div className="list-row"><strong>{text("programDirectory")}</strong><span>{props.displayPath}</span></div>
    {props.skills.length > 0 && <div className="list-row"><strong>{text("bundledSkills")}</strong><span>{props.skills.join("、")}</span></div>}
  </div>;
}
