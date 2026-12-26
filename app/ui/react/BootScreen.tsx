import { Component, createElement as h, type ReactNode } from "react";
import { useTrustedUiText, type InterfaceMessage } from "../app/interface-messages";
import { useStartupCopy } from "../app/startup-copy";

export function BootScreen({ messageKey = "opening", as = "main" }: { messageKey?: InterfaceMessage; as?: "main" | "div" }) {
  const text = useTrustedUiText(), startup = useStartupCopy();
  return h(as, { className: "boot-screen", lang: startup?.locale },
    h("img", { src: "/icons/pinory.svg", width: 44, height: 44, alt: "Pinory" }),
    h("p", { role: "status" }, startup?.messages[messageKey] ?? text(messageKey)),
  );
}

export function StartupError({ message, retry, returnToWorkspace }: {
  message?: string; retry?: () => void; returnToWorkspace?: boolean;
} = {}) {
  const text = useTrustedUiText(), startup = useStartupCopy();
  return <main className="boot-screen" lang={startup?.locale}>
    <img src="/icons/pinory.svg" width="44" height="44" alt="Pinory" />
    <p role="alert">{message ?? startup?.messages.startupUnavailable ?? text("startupUnavailable")}</p>
    <div className="boot-screen-actions">
      <button type="button" onClick={retry ?? (() => location.reload())}>{startup?.messages.retry ?? text("retry")}</button>
      {returnToWorkspace && <a href={location.pathname}>{startup?.messages.returnToWorkspace ?? text("returnToWorkspace")}</a>}
    </div>
  </main>;
}

export class StartupErrorBoundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(cause: unknown) { console.error("Pinory could not open", cause); }
  render() { return this.state.failed ? <StartupError /> : this.props.children; }
}
