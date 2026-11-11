import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import "./home-screen-guide.css";

type Platform = "ios" | "android" | "other";

export function HomeScreenGuide({ onOpen }: { onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const [installed, setInstalled] = useState(false);
  const [platform, setPlatform] = useState<Platform>("other");
  const panel = useRef<HTMLElement>(null);
  const titleId = useId();
  const address = `${window.location.origin}/`;

  useEffect(() => {
    if (!open) return;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel.current?.focus();
    return () => { if (previousFocus?.isConnected) previousFocus.focus(); };
  }, [open]);

  const showGuide = () => {
    const userAgent = navigator.userAgent || "";
    setPlatform(/android/i.test(userAgent)
      ? "android"
      : /iPad|iPhone|iPod/i.test(userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
        ? "ios"
        : "other");
    setInstalled((navigator as Navigator & { standalone?: boolean }).standalone === true
      || (typeof window.matchMedia === "function" && window.matchMedia("(display-mode: standalone)").matches));
    setOpen(true);
    onOpen();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") { event.stopPropagation(); setOpen(false); return; }
    if (event.key !== "Tab" || !panel.current) return;
    const focusable = [...panel.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], summary, [tabindex="0"]')]
      .filter(element => !element.matches(":disabled") && !element.closest("[inert]") && element.getClientRects().length > 0);
    const first = focusable[0], last = focusable.at(-1);
    if (!first || !last) { event.preventDefault(); return; }
    if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && (document.activeElement === last || document.activeElement === panel.current)) { event.preventDefault(); first.focus(); }
  };

  return <>
    <button type="button" onClick={showGuide}>添加到主屏幕</button>
    {open && createPortal(<div className="dialog-backdrop home-screen-guide-backdrop" onClick={event => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section ref={panel} className="dialog home-screen-guide" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} onKeyDown={handleKeyDown}>
        <header className="dialog-header">
          <span className="dialog-title-block"><strong id={titleId}>添加到主屏幕</strong><span className="dialog-subtitle">Pinory｜元栖</span></span>
          <button type="button" className="dialog-close" title="关闭" aria-label="关闭" onClick={() => setOpen(false)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg></button>
        </header>
        <div className="dialog-body">
          <div className="home-screen-guide-heading">
            <img src="/icons/apple-touch-icon.png" width="56" height="56" alt="" />
            <div><strong>{installed ? "已从主屏幕打开" : "点图标即可打开"}</strong><p>无需开发者账号，也无需安装签名包。</p></div>
          </div>
          {!installed && platform === "ios" ? <>
            <p>在 iPhone 或 iPad 上，只需添加一次：</p>
            <ol><li>用 <strong>Safari</strong> 打开下面的地址。</li><li>点击<strong>分享</strong>按钮，再选择<strong>添加到主屏幕</strong>。若没有看到，向下滚动操作列表。</li><li>若出现以 Web App 打开的选项，请保持开启，再点击<strong>添加</strong>。</li></ol>
            <code className="home-screen-address">{address}</code>
            <p>以后点击主屏幕上的 Pinory 图标，就能在独立窗口中使用。</p>
          </> : !installed && platform === "android" ? <>
            <p>在 Android 手机上，只需用 Chrome 添加一次：</p>
            <ol><li>用 <strong>Chrome</strong> 打开下面的地址。</li><li>点击右上角<strong>⋮</strong>菜单，选择<strong>添加到主屏幕</strong>或<strong>安装应用</strong>。</li><li>确认安装，回到主屏幕后点击 Pinory 图标即可在独立窗口中使用。</li></ol>
            <code className="home-screen-address">{address}</code>
          </> : !installed ? <>
            <p>在手机或平板上，只需添加一次：</p>
            <ol><li>用设备上的浏览器打开下面的地址。</li><li>在浏览器菜单中选择<strong>添加到主屏幕</strong>或<strong>安装应用</strong>。</li><li>确认后从主屏幕点击 Pinory 图标。</li></ol>
            <code className="home-screen-address">{address}</code>
          </> : null}
          <p>使用时需要能连接运行 Pinory 的电脑或 NAS。首次从主屏幕打开时，可能需要重新登录；后续会按当前登录设置保留登录状态。</p>
        </div>
        <footer className="dialog-footer"><button className="primary" type="button" onClick={() => setOpen(false)}>知道了</button></footer>
      </section>
    </div>, document.body)}
  </>;
}
