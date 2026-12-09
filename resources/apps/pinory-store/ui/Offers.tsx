import { useEffect, useState } from 'react';
import { useStoreText } from './store-language.tsx';

export type Offer = {
  id: string;
  name: string;
  description: string;
  period: { kind: 'perpetual' } | { kind: 'days'; days: number };
  sale: { points?: number; money?: { amount: number; currency: string }; accountLimit?: number };
  license?: {terminalLimit:number; versionRange:string; delivery?:string; updateDays?:number; capabilities:string[]};
  bot?: {kind:string; quota?:number; window?:{hours:number; quota:number};
    meter?: {kind:'total'; rate:number} | {kind:'by-part'; input:number; output:number; cacheRead:number; cacheWrite:number}};
  cashPayment?: boolean;
  url: string;
};

export function Offers({ packageId, issuer, request }: {
  packageId: string;
  issuer?: string;
  request: (body: unknown, signal?: AbortSignal) => Promise<{ items: Offer[] }>;
}) {
  const { text } = useStoreText();
  const [items, setItems] = useState<Offer[]>();
  const [error, setError] = useState(false);
  const [rev, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError(false);
    request({ action: 'offers', packageId }, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setItems(result.items); })
      .catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [packageId, rev]);
  return <section>
    <h2>{text('extensionOffers')}</h2>
    {error ? <p>{text('offersFailed')} <button onClick={() => refresh((n) => n + 1)}>{text('retry')}</button></p>
      : !items ? <p role="status">{text('readingOffers')}</p> : <OfferCards items={items} issuer={issuer} />}
  </section>;
}

export function OfferCards({ items, issuer }: { items: Offer[]; issuer?: string }) {
  const { locale, text } = useStoreText();
  if (!items.length) return <p className="identity">{text('noOffers')}</p>;
  return <>{items.map((offer) => {
        let link: string | undefined;
        try {
          const url = new URL(offer.url);
          if (issuer && url.origin === new URL(issuer).origin && ['http:', 'https:'].includes(url.protocol)) link = url.href;
        } catch { /* A catalog response cannot set the account destination. */ }
        const {points, money} = offer.sale;
        const free = points === 0 || money?.amount === 0;
        const prices = [];
        if (!free && money) {
          const formatter = new Intl.NumberFormat(locale,{style:'currency',currency:money.currency});
          prices.push(formatter.format(money.amount / 10 ** formatter.resolvedOptions().maximumFractionDigits!));
        }
        if (!free && points) prices.push(text('pointsPrice',{points:points.toLocaleString(locale)}));
        const license = offer.license, bot = offer.bot;
        const meter = (bot?.quota || bot?.window) ? bot.meter : undefined;
        return <div className="release" key={offer.id}>
          <div className="row"><strong>{offer.name}</strong><span className="identity">
            {offer.period.kind === 'days' ? text('days', { count: offer.period.days }) : text('noExpiry')}
            {offer.sale.accountLimit ? ' · ' + text('accountLimit', { count: offer.sale.accountLimit }) : ''}
          </span></div>
          {offer.description && <p>{offer.description}</p>}
          {license && <p className="identity">{[
            text(license.delivery === 'offline' ? 'offlineLicense' : 'onlineLicense'),
            text('terminalLimit',{count:license.terminalLimit}), text('versionRange',{range:license.versionRange}),
            license.updateDays && text('updatePeriod',{days:license.updateDays}), ...license.capabilities
          ].filter(Boolean).join(' · ')}</p>}
          {meter && <p className="identity">{meter.kind === 'total' ? text('botRate',{rate:meter.rate.toLocaleString(locale)})
            : text('botPartRate',{input:meter.input.toLocaleString(locale), output:meter.output.toLocaleString(locale),
              cacheRead:meter.cacheRead.toLocaleString(locale), cacheWrite:meter.cacheWrite.toLocaleString(locale)})}</p>}
          {bot && <p className="identity">{[text(bot.kind === 'flow' ? 'flowPlan' : 'periodPlan'),
            bot.quota ? text('botQuota',{count:bot.quota.toLocaleString(locale)}) : text('unlimitedQuota'),
            bot.window && text('botWindow',{hours:bot.window.hours,count:bot.window.quota.toLocaleString(locale)})
          ].filter(Boolean).join(' · ')}</p>}
          {prices.length > 0 && <strong>{prices.join(text('priceAlternative'))} </strong>}
          {link && <a href={link} target="_blank" rel="noreferrer">
            {free ? text('claim') : offer.cashPayment || (points && money) ? text('purchase') : points
              ? text('usePoints') : text('redeemCode')}
          </a>}
        </div>;
      })}
  </>;
}
