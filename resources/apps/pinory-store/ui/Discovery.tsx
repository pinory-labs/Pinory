import { useEffect, useRef, useState } from 'react';
import { useStoreText } from './store-language.tsx';
export type Query = Record<string, string>;
type Request = (b: any, s?: AbortSignal) => Promise<any>;
function useRead(request: Request, action: string, packageId: string, revision: number, offset = 0) {
  const ref = useRef(request);
  ref.current = request;
  const [data, set] = useState<any>(),
    [error, fail] = useState('');
  useEffect(() => {
    set(undefined);
    fail('');
    if (!action) return;
    const c = new AbortController();
    ref
      .current({ action, packageId, offset }, c.signal)
      .then((v) => {
        if (!c.signal.aborted) set(v);
      })
      .catch((e) => {
        if (!c.signal.aborted) fail(e.message);
      });
    return () => c.abort();
  }, [action, packageId, revision, offset]);
  return { data, error };
}
export function Discovery({
  request,
  query,
  change,
}: {
  request: Request;
  query: Query;
  change: (q: Query) => void;
}) {
  const { locale, text } = useStoreText(),
    tags = useRead(request, 'tags', '', 0);
  const select = (key: string, label: string, values: string[][]) => (
    <label>
      {label}{' '}
      <select value={query[key] ?? ''} onChange={(e) => change({ ...query, [key]: e.target.value })}>
        <option value="">{key === 'sort' ? text('discoveryRecentlyupdated') : text('discoveryAll')}</option>
        {values.map(([v, n]) => (
          <option key={v} value={v}>
            {n}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="market-filters">
      {select(
        'tag',
        text('discoveryTag'),
        (tags.data?.items ?? []).map((v: any) => [v.id, v[locale] ?? v[locale.split('-')[0]] ?? v.en]),
      )}
      {select('license', text('discoveryAccess'), [
        ['free', text('discoveryFreedownload')],
        ['licensed', text('discoveryLicensed')],
      ])}
      {select('platform', text('discoveryRunson'), [
        ['win32', 'Windows'],
        ['darwin', 'macOS (Apple Silicon)'],
        ['linux', 'Linux'],
        ['isolated', text('discoveryIsolatedsystem')],
      ])}
      {select('sort', text('discoverySort'), [
        ['new', text('discoveryNew')],
        ['rated', text('discoveryToprated')],
        ['favorites', text('discoveryMostsaved')],
        ['downloads', text('discoveryDownloads')],
        ['installs', text('discoveryReportedinstalls')],
        ['trending', text('discoveryTrending')],
      ])}
      <label>
        <input
          type="checkbox"
          checked={query.favorite === '1'}
          onChange={(e) => change({ ...query, favorite: e.target.checked ? '1' : '' })}
        />{' '}
        {text('discoverySaved')}
      </label>
    </div>
  );
}
export function Community({ request, id }: { request: Request; id: string }) {
  const { text } = useStoreText(),
    [v, refresh] = useState(0),
    [offset, page] = useState(0),
    [busy, lock] = useState(false),
    [error, fail] = useState(''),
    [body, edit] = useState(''),
    [report, pick] = useState(''),
    [reason, explain] = useState('');
  const { data: c, error: e } = useRead(request, 'community', id, v),
    feed = useRead(request, c?.comments ? 'comments' : '', id, v, offset);
  const act = async (action: string, value: unknown, commentId?: string) => {
    lock(true);
    fail('');
    try {
      await request({ action, packageId: id, value, commentId });
      refresh((n) => n + 1);
      if (action === 'comment') {
        edit('');
        page(0);
      }
      pick('');
    } catch (err) {
      fail((err as Error).message);
    } finally {
      lock(false);
    }
  };
  return (
    <section>
      {(e || error || feed.error) && <p role="alert">{e || error || feed.error}</p>}
      {c && (
        <>
          <div className="market-filters">
            <button
              aria-pressed={c.favorite}
              disabled={busy}
              onClick={() => void act('favorite', { value: !c.favorite })}
            >
              {c.favorite ? text('discoveryAlreadySaved') : text('discoverySave')}
            </button>
            <span>{c.votes ? `${c.average}/5 (${c.votes})` : text('discoveryNoratingsyet')}</span>
            {!c.author && (
              <label>
                {text('discoveryYourrating')}{' '}
                <select
                  disabled={busy}
                  value={c.mine ?? ''}
                  onChange={(e) =>
                    void act('rating', { stars: e.target.value ? Number(e.target.value) : null })
                  }
                >
                  <option value="">{text('discoveryUnrated')}</option>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {c.comments && (
            <>
              <h3>{text('discoveryComments')}</h3>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void act('comment', { body });
                }}
              >
                <input
                  aria-label={text('discoveryComment')}
                  required
                  value={body}
                  maxLength={2000}
                  onChange={(e) => edit(e.target.value)}
                />
                <button disabled={busy}>{text('discoveryPost')}</button>
              </form>
              {feed.data?.items.map((x: any) => (
                <div key={x.id}>
                  <strong>{x.name}</strong>
                  <p>{x.body}</p>
                  <button
                    disabled={busy}
                    onClick={() => (x.mine ? void act('withdraw', {}, x.id) : (pick(x.id), explain('')))}
                  >
                    {x.mine ? text('discoveryWithdraw') : text('discoveryReport')}
                  </button>
                  {report === x.id && (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        void act('report', { reason }, x.id);
                      }}
                    >
                      <input
                        required
                        aria-label={text('discoveryReason')}
                        maxLength={500}
                        value={reason}
                        onChange={(e) => explain(e.target.value)}
                      />
                      <button disabled={busy}>{text('discoverySubmit')}</button>
                    </form>
                  )}
                </div>
              ))}
              {offset > 0 && <button onClick={() => page(offset - 20)}>{text('discoveryPrevious')}</button>}
              {feed.data?.next != null && (
                <button onClick={() => page(feed.data.next)}>{text('discoveryNext')}</button>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
}
