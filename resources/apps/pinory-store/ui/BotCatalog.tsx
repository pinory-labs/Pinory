import { useEffect, useState } from "react";
import { OfferCards, type Offer } from "./Offers.tsx";
import { useStoreText } from "./store-language.tsx";

type Listing = { id: string; name: string; summary: string; seller: string; host: string;
  service_state: 'live' | 'paused'; unavailable_reason?: string | null };

export function BotCatalog({ search, issuer, request }: {
  search: string; issuer: string;
  request: (body: Record<string, unknown>, signal?: AbortSignal) => Promise<any>;
}) {
  const { text } = useStoreText();
  const [offsets, setOffsets] = useState([0]), [items, setItems] = useState<Listing[]>();
  const offset = offsets[offsets.length - 1];
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [selected, select] = useState<string>(), [detail, setDetail] = useState<(Listing & { offers: Offer[] })>();
  const [listError, setListError] = useState(""), [detailError, setDetailError] = useState("");
  const [listRevision, retryList] = useState(0), [detailRevision, retryDetail] = useState(0);
  const unavailable = (item: Listing) => text(item.unavailable_reason === 'host-offline' ? 'botHostOffline' : 'botSourceUnavailable');
  useEffect(() => {
    const controller = new AbortController();
    setItems(undefined); setListError("");
    request({ action: "bots", q: search, offset }, controller.signal)
      .then(result => { if (!controller.signal.aborted) { setItems(result.items); setNextOffset(result.nextOffset ?? null); } })
      .catch(e => { if (!controller.signal.aborted) setListError(e.message); });
    return () => controller.abort();
  }, [search, offset, listRevision]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setDetail(undefined); setDetailError("");
    request({ action: "botDetail", product: selected }, controller.signal)
      .then(result => { if (!controller.signal.aborted) setDetail(result); })
      .catch(e => { if (!controller.signal.aborted) setDetailError(e.message); });
    return () => controller.abort();
  }, [selected, detailRevision]);
  if (selected) return <article>
    <button onClick={() => select(undefined)}>{text('back')}</button>
    {detailError ? <p role="alert">{detailError} <button onClick={() => retryDetail(n => n + 1)}>{text('retry')}</button></p> : detail?.id === selected ? <>
      <h1>{detail.name}</h1><p>{detail.summary}</p>
      <p className="identity">{detail.seller} · {text('botOperator', { host: detail.host })}</p>
      <p>{text('botUsage')}</p>
      <section><h2>{text('botOffers')}</h2>{detail.service_state !== 'live' ? <p>{unavailable(detail)}</p>
        : detail.offers.length ? <OfferCards items={detail.offers} issuer={issuer} /> : <p>{text('noBotOffers')}</p>}</section>
    </> : <p role="status">{text('loadingBot')}</p>}
  </article>;
  if (listError) return <p className="empty" role="alert">{listError} <button onClick={() => retryList(n => n + 1)}>{text('retry')}</button></p>;
  if (!items) return <p className="empty" role="status">{text('loadingBot')}</p>;
  return <>
    <div className="catalog">{items.map(item => <button className="item" key={item.id} onClick={() => select(item.id)}>
      <div><strong>{item.name}</strong><p>{item.summary}</p><small>{item.seller} · {item.host}</small></div>
      {item.service_state !== 'live' && <span>{unavailable(item)}</span>}
    </button>)}</div>
    {!items.length && <p className="empty">{text('noBots')}</p>}
    {(offsets.length > 1 || nextOffset !== null) && <div className="pagination">
      <button disabled={offsets.length === 1} onClick={() => setOffsets(previous => previous.slice(0, -1))}>{text('previous')}</button><span>{text('page', { number: offsets.length })}</span>
      <button disabled={nextOffset === null} onClick={() => { if (nextOffset !== null) setOffsets([...offsets, nextOffset]); }}>{text('next')}</button>
    </div>}
  </>;
}
