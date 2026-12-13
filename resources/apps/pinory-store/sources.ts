import type { ConnectedService, ServiceListing } from '../../extension-runtime/service-contract.ts';

// A running Core may predate withStatus. An empty legacy list says nothing
// about account binding, and may still gain delegated markets on a second read.
export type MarketSources = { items: ConnectedService[]; connected?: ServiceListing['connected'] };

export function marketSources(value: unknown): MarketSources {
  const listing = Array.isArray(value) ? { items: value } : value;
  if (!listing || typeof listing !== 'object' || !('items' in listing) || !Array.isArray(listing.items)
    || !listing.items.every(item => item && typeof item.id === 'string' && typeof item.name === 'string')
    || ('connected' in listing && typeof listing.connected !== 'boolean')) {
    throw new Error('Invalid marketplace directory');
  }
  return { items: listing.items, ...('connected' in listing && { connected: listing.connected as boolean }) };
}
