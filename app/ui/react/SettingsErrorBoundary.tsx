import { Component, type ReactNode } from "react";
import { useUiText } from "../app/interface-messages";

function SettingsUnavailable({ close }: { close: () => void }) {
  const text = useUiText();
  return <section className="settings-page" aria-label={text("settingsUnavailable")}>
    <div className="settings-page-body">
      <p role="alert">{text("settingsUnavailableHint")}</p>
      <button type="button" className="primary" onClick={close}>{text("closeSettingsPage")}</button>
    </div>
  </section>;
}

export class SettingsErrorBoundary extends Component<{ children: ReactNode; close: () => void; resetKey?: string | null }, { failed: boolean; resetKey?: string | null }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(cause: unknown) { console.error("设置页打开失败", cause); }
  componentDidUpdate(previous: Readonly<SettingsErrorBoundary["props"]>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false, resetKey: this.props.resetKey });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return <SettingsUnavailable close={this.props.close} />;
  }
}
