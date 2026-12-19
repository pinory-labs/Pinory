import { runtimeRequirementCategory, runtimeRequirementLabel, type ExecutionRequirements } from '../../../extension-runtime/package-contract.ts';
import { useStoreText } from './store-language.tsx';
import { emptyGroup, environmentCount, targetsFor, type PublishDraft, type PublishTarget, type TargetGroup } from './release-targets.ts';

const platforms = { win32: 'Windows', darwin: 'macOS (Apple Silicon)', linux: 'Linux' } as const;
type Text = ReturnType<typeof useStoreText>['text'];
const targetName = (id: PublishTarget, text: Text) => id === 'isolated-linux' ? text('isolatedSystem') : text('localPlatform', { platform: platforms[id] });
const runtimeName = (id: string, text: Text) => runtimeRequirementCategory(id) === 'browser' ? text('browser') : runtimeRequirementLabel(id);
export function requirementsLabel(value: ExecutionRequirements, text: Text): string {
  return value.environments.map(env => {
    const runtimes = [...new Set(env.runtimes.map(id => runtimeName(id, text)))];
    return [targetsFor(env).map(p => targetName(p, text)).join(' / '), env.architectures?.join('/'), runtimes.join(', ')].filter(Boolean).join(' · ');
  }).join('; ');
}
export function Requirements({ value, onChange, disabled, theme }: { value: PublishDraft; onChange: (value: PublishDraft) => void; disabled?: boolean; theme?: boolean }) {
  const { text } = useStoreText();
  const update = (index: number, patch: Partial<TargetGroup>) => onChange({ ...value, groups: value.groups.map((env, i) => i === index ? { ...env, ...patch } : env) });
  const group = (index: number, field: 'targets' | 'architectures' | 'runtimes', options: [string, string][], title: string) => {
    const selected = value.groups[index]![field] ?? [];
    return <fieldset disabled={disabled}><legend>{title}</legend>{options.map(([id, text]) => <label className="check" key={id}><input type="checkbox" disabled={field === 'targets' && id === 'darwin' && value.groups[index]!.architectures?.some(arch => arch !== 'arm64')} checked={(selected as string[]).includes(id)} onChange={() => {
      const next = (selected as string[]).includes(id) ? selected.filter(item => item !== id) : [...selected, id]; update(index, { [field]: field === 'architectures' && !next.length ? undefined : next });
    }} />{text}</label>)}</fieldset>;
  };
  const count = value.groups.reduce((n, g) => n + environmentCount(g.targets), 0);
  return <section className="requirements">
    {value.groups.map((env, index) => <div className="environment" key={index}>
      {value.groups.length > 1 && <div className="row"><strong>{text('environmentNumber', { number: index + 1 })}</strong><button type="button" disabled={disabled} onClick={() => onChange({ ...value, groups: value.groups.filter((_, i) => i !== index) })}>{text('remove')}</button></div>}
      {group(index, 'targets', Object.entries(platforms), text('localExecution'))}
      {group(index, 'targets', [['isolated-linux', text('isolatedSystem')]], text('isolatedExecution'))}
      {!theme && env.targets.includes('isolated-linux') && <small>{text('requirementsHint')}</small>}
      <details><summary>{text('targetConstraints')}</summary>
      {group(index, 'architectures', (['x64', 'arm64', 'ia32', 'arm', 'riscv64'] as const).filter(id => !env.targets.includes('darwin') || id === 'arm64').map(id => [id, id]), text('cpu'))}
      {group(index, 'runtimes', [...new Set(['node', 'python', 'browser', ...env.runtimes])].map(id => [id, runtimeName(id, text)]), text('runtimes'))}
      </details>
    </div>)}
    <div className="row">{(['minPinoryVersion', 'minHostApiVersion'] as const).map(key =>
      <label key={key}>{text(key)}<input disabled={disabled} value={value[key] ?? ''} placeholder={text('optionalVersion')}
        onChange={event => onChange({ ...value, [key]: event.currentTarget.value.trim() || undefined })} /></label>)}</div>
    {count > 16 && <p role="alert">{text('environmentLimit')}</p>}
    <button type="button" disabled={disabled || value.groups.length >= 16 || count >= 16} onClick={() => onChange({ ...value, groups: [...value.groups, emptyGroup()] })}>{text('addEnvironment')}</button>
  </section>;
}
