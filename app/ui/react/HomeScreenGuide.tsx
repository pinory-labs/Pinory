import { useUiText } from "../app/interface-messages";
import { useBrandName } from "./BrandMark";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import "./home-screen-guide.css";

type Platform = "ios" | "android" | "other";

export function HomeScreenGuide({ onOpen }: { onOpen: () => void }) {
  const text = useUiText();
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" onClick={() => { setOpen(true); onOpen(); }}>{text("addToHomeScreen")}</button>
    {open && <HomeScreenDialog close={() => setOpen(false)}/>}
  </>;
}

export function HomeScreenDialog({ close }: { close: () => void }) {
  const text = useUiText();
  const brand = useBrandName();
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const address = `${window.location.origin}/`;

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
  }, []);

  const userAgent = navigator.userAgent || "";
  const platform: Platform = /android/i.test(userAgent)
      ? "android"
      : /iPad|iPhone|iPod/i.test(userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
        ? "ios"
        : "other";
  const installed = (navigator as Navigator & { standalone?: boolean }).standalone === true
      || (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { event.stopPropagation(); close(); return; }
    if (event.key !== "Tab" || !panel.current) return;
    const focusable = [...panel.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
      .filter(element => !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
    const first = focusable[0], last = focusable.at(-1);
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
  };

  return createPortal(<div className="dialog-backdrop home-screen-guide-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
      <section ref={panel} className="dialog home-screen-guide" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={handleKeyDown}>
        <header className="dialog-header">
          <span className="dialog-title-block"><strong id={titleId}>{text("addToHomeScreen")}</strong><span className="dialog-subtitle">{brand.combined}</span></span>
          <button type="button" className="dialog-close" title={text("closeAction")} aria-label={text("closeAction")} onClick={close}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
        </header>
        <div className="dialog-body">
          <div className="home-screen-guide-heading">
            <img src="/icons/apple-touch-icon.png" width="56" height="56" alt="" />
            <div><strong>{installed ? text("openedFromHomeScreen") : text("openFromIcon")}</strong><p>{text("noDeveloperAccountNeeded")}</p></div>
          </div>
          {!installed && platform === "ios" ? <>
            <p>{text("addOnIos")}</p>
            <ol><li>{text("openInstallAddress", { browser: "Safari" })}</li><li>{text("iosShareInstall")}</li><li>{text("iosEnableWebApp")}</li></ol>
            <code className="home-screen-address">{address}</code>
            <p>{text("openInstalledIos")}</p>
          </> : !installed && platform === "android" ? <>
            <p>{text("addOnAndroid")}</p>
            <ol><li>{text("openInstallAddress", { browser: "Chrome" })}</li><li>{text("androidMenuInstall")}</li><li>{text("openInstalledAndroid")}</li></ol>
            <code className="home-screen-address">{address}</code>
          </> : !installed ? <>
            <p>{text("addOnMobile")}</p>
            <ol><li>{text("openAddressMobile")}</li><li>{text("mobileMenuInstall")}</li><li>{text("openInstalledMobile")}</li></ol>
            <code className="home-screen-address">{address}</code>
          </> : null}
          <p>{text("installedNetworkHint")}</p>
        </div>
        <footer className="dialog-footer"><button className="primary" type="button" onClick={close}>{text("gotIt")}</button></footer>
      </section>
    </div>, document.body);
}
