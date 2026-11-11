export type ExtensionSettingsSummaryProps = {
  kind: "app" | "plugin";
  id: string;
  description?: string;
  displayPath: string;
  skills: string[];
};

export function ExtensionSettingsSummary(props: ExtensionSettingsSummaryProps) {
  return <div className="extension-summary">
    {props.description && <p>{props.description}</p>}
    <div className="list-row"><strong>配置位置</strong><span>.pi/settings.json · {props.kind === "app" ? "apps" : "plugins"}.entries.{props.id}.config</span></div>
    <div className="list-row"><strong>程序目录</strong><span>{props.displayPath}</span></div>
    {props.skills.length > 0 && <div className="list-row"><strong>附带 Skill</strong><span>{props.skills.join("、")}</span></div>}
  </div>;
}
