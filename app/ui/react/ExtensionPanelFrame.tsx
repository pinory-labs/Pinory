import { useCallback, useEffect, useRef, type ComponentPropsWithoutRef } from "react";
import { useExtensionLanguage } from "../app/extension-language";

type PanelProps = Omit<ComponentPropsWithoutRef<"iframe">, "src" | "srcDoc" | "onLoad"> & {
  src: string; kind: "app" | "plugin"; packageId: string; languages?: string[];
};

/** A language change updates the mounted panel, without changing its URL or form state. */
export function ExtensionPanelFrame({ src, kind, packageId, languages, ...props }: PanelProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const locale = useExtensionLanguage(kind, packageId, languages);
  const sendLocale = useCallback(() => {
    const origin = window.location.origin;
    if (src && new URL(src, origin).origin === origin) {
      frame.current?.contentWindow?.postMessage({ type: "pinory:panel-locale", locale }, origin);
    }
  }, [locale, src]);
  useEffect(sendLocale, [sendLocale]);
  return <iframe {...props} src={src} ref={frame} onLoad={sendLocale} />;
}
