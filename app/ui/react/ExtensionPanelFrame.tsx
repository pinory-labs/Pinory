import { useCallback, useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { useInterfaceLanguage } from "../app/interface-language";

type PanelProps = Omit<ComponentPropsWithoutRef<"iframe">, "src" | "srcDoc" | "onLoad"> & { src: string };

/** A language change updates the mounted panel, without changing its URL or form state. */
export function ExtensionPanelFrame({ src, ...props }: PanelProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const locale = useInterfaceLanguage();
  const sendLocale = useCallback(() => {
    const origin = window.location.origin;
    if (src && new URL(src, origin).origin === origin) {
      frame.current?.contentWindow?.postMessage({ type: "pinory:panel-locale", locale }, origin);
    }
  }, [locale, src]);
  useEffect(sendLocale, [sendLocale]);
  return <iframe {...props} src={src} ref={frame} onLoad={sendLocale} />;
}
