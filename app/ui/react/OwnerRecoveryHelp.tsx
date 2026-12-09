import { useUiText } from '../app/interface-messages';

export function OwnerRecoveryHelp() {
  const text=useUiText();
  return <details className="auth-recovery"><summary>{text('forgotOwnerPassword')}</summary><p>{text('ownerRecoveryHint')}</p><code>pinory recover-owner</code></details>;
}
