import { useStoreText } from './store-language.tsx';
import type { deliverySummary } from '../../../extension-runtime/linux-release.ts';

export type Delivery = ReturnType<typeof deliverySummary>;
export function DeliveryDetails({ delivery }: { delivery: Delivery }) {
  const { text } = useStoreText();
  const groups = new Map<string, { platforms: string[]; missing: number; runtimes: string[] }>();
  for (const { target, missing, runtimes } of delivery.targets) {
    const key = JSON.stringify([missing, runtimes]);
    const group = groups.get(key) ?? { platforms: [], missing, runtimes };
    group.platforms.push(target);
    groups.set(key, group);
  }
  return <div className="identity">
    <div>{text('expandedSize', { size: (delivery.expandedBytes / 1048576).toFixed(2) })}</div>
    {[...groups.values()].map(({ platforms, missing, runtimes }) => <div key={platforms[0]}>
      {groups.size > 1 && `${platforms.join(', ')}: `}
      {missing ? text('missingArchives', { count: missing }) : text('completeArchives')}
      {runtimes.length > 0 && ` · ${text('runtimeList', { list: runtimes.join(', ') })}`}
    </div>)}
  </div>;
}
