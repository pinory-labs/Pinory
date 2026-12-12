import { useEffect, useRef, useState } from 'react';
import type { MarketRequest } from './Publisher.tsx';
import { useStoreText } from './store-language.tsx';
export type ProductImage = { id: string; kind: 'logo' | 'screenshot'; size_bytes: number };
const rasterImage = (url: unknown): url is string => typeof url === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/.test(url);
export function ProductIcon({ name, dataUrl, packageId, mediaId, request }: { name: string; dataUrl?: string; packageId?: string; mediaId?: string; request?: MarketRequest }) {
  const root = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState<{ key: string; url: string }>();
  const key = mediaId ? packageId + ':' + mediaId : '';
  useEffect(() => {
    if (visible || !mediaId || !root.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); } });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [visible, mediaId]);
  useEffect(() => {
    if (!visible || !packageId || !mediaId || !request) return;
    const controller = new AbortController();
    request({ action: 'media', packageId, mediaId }, controller.signal).then(r => {
      if (!controller.signal.aborted && rasterImage(r.dataUrl)) setImage({ key, url: r.dataUrl });
    }).catch(() => {});
    return () => controller.abort();
  }, [visible, key]);
  const url = dataUrl ?? (image?.key === key ? image.url : undefined);
  return <span className="icon" ref={root} aria-hidden="true">{rasterImage(url) ? <img src={url} alt="" /> : Array.from(name)[0]?.toUpperCase()}</span>;
}
export function ProductMedia({ item, packageId, request }: { item: ProductImage; packageId: string; request: MarketRequest }) {
  const { text } = useStoreText();
  const [url, setUrl] = useState(''), [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    request({ action: 'media', packageId, mediaId: item.id }, controller.signal).then(r => {
      if (!controller.signal.aborted && rasterImage(r.dataUrl)) setUrl(r.dataUrl);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [packageId, item.id]);
  return url ? <><button type="button" className="shot-expand" aria-label={text('expandScreenshot')}
      onClick={e=>(e.currentTarget.nextElementSibling as HTMLDialogElement).showModal()}>
      <img className={'product-image ' + item.kind} src={url} alt={text(item.kind === 'logo' ? 'productIcon' : 'screenshot')} /></button>
      <dialog className="shot-full" onClick={e=>e.currentTarget.close()}><img src={url} alt={text('screenshot')} />
        <button type="button" autoFocus aria-label={text('dismissImage')}>×</button></dialog></>
    : <span className="identity" role="status">{text(failed ? 'imageUnavailable' : 'loadingImage')}</span>;
}
