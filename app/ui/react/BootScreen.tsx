import { Component, createElement as h, type ReactNode } from "react";
import { useUiText } from "../app/interface-messages";

export function BootScreen({ message }: { message?: string }) {
  const text = useUiText();
  return h("main", { className: "boot-screen" },
    h("img", { src: "/icons/pinory.svg", width: 44, height: 44, alt: "Pinory" }),
    h("p", { role: "status" }, message ?? text("opening")),
  );
}

function StartupError() {
  const text = useUiText();
  return <main className="boot-screen">
    <img src="/icons/pinory.svg" width="44" height="44" alt="Pinory" />
    <p role="alert">{text("startupUnavailable")}</p>
    <button type="button" onClick={() => location.reload()}>{text("retry")}</button>
  </main>;
}

export class StartupErrorBoundary extends Component<{ children?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(cause: unknown) { console.error("Pinory could not open", cause); }
  render() { return this.state.failed ? <StartupError /> : this.props.children; }
}
