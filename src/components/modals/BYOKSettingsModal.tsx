'use client';

import { useRef, useState, type FormEvent } from 'react';
import { ChevronRight, Eye, EyeOff, Info, Lock } from 'lucide-react';
import type { LLMProviderId } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import { Button, Input, ModalShell, SegmentedControl } from '@/components/ui';
import { useAccountKey } from '@/hooks/useAccountKey';
import { useBYOKKeys, validateBYOKKey } from '@/hooks/useBYOKKeys';
import { useVertexEntitlement } from '@/hooks/useVertexEntitlement';
import { MockCheckoutPanel } from './MockCheckoutPanel';
import { SavedKeyCard } from './SavedKeyCard';

const PROVIDER_ORDER: readonly LLMProviderId[] = ['anthropic', 'google', 'openai', 'vertex'];
type KeepChoice = 'session' | 'account';

const KEY_PLACEHOLDERS: Partial<Record<LLMProviderId, string>> = {
  anthropic: 'sk-ant-api…',
  google: 'AIza…',
  openai: 'sk-…',
};

export interface BYOKSettingsModalProps {
  open: boolean;
  onClose: () => void;
  initialProvider?: LLMProviderId;
}

export function BYOKSettingsModal({ open, onClose, initialProvider }: BYOKSettingsModalProps) {
  if (!open) return null;
  return <BYOKSettingsForm onClose={onClose} initialProvider={initialProvider} />;
}

function BYOKSettingsForm({ onClose, initialProvider }: { onClose: () => void; initialProvider?: LLMProviderId }) {
  const { settings, saveSettings, clearSettings } = useBYOKKeys();
  const [provider, setProvider] = useState<LLMProviderId>(initialProvider ?? settings?.provider ?? 'anthropic');
  const [apiKey, setApiKey] = useState(settings?.apiKey ?? '');
  const [modelFast, setModelFast] = useState(settings?.modelFast ?? '');
  const [modelDeep, setModelDeep] = useState(settings?.modelDeep ?? '');
  const [passcode, setPasscode] = useState(settings?.demoPasscode ?? '');
  const [reveal, setReveal] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const entitlement = useVertexEntitlement();
  const account = useAccountKey();
  const [keep, setKeep] = useState<KeepChoice>('session');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const keyInputRef = useRef<HTMLInputElement>(null);
  // Advanced settings start open when any of them already has a value; never re-forced after the user toggles.
  const [advancedOpen] = useState(() => Boolean(settings?.modelFast || settings?.modelDeep || settings?.demoPasscode));

  const isVertex = provider === 'vertex';
  const models = DEFAULT_PROVIDER_MODELS[provider];
  const keyError = validateBYOKKey(apiKey);
  const toAccount = keep === 'account' && account.signedIn && !isVertex;
  const saved = account.credential;
  const canSave = isVertex
    ? entitlement.status === 'entitled'
    : !keyError && !busy && (apiKey.trim().length > 0 || (!toAccount && passcode.trim().length > 0));

  function changeProvider(next: LLMProviderId) {
    setProvider(next);
    setModelFast('');
    setModelDeep('');
  }

  function replaceSaved() {
    if (saved && saved.provider !== provider) changeProvider(saved.provider);
    setKeep('account');
    keyInputRef.current?.focus();
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (toAccount) {
      setBusy(true);
      setSubmitError(null);
      const result = await account.save({ provider, apiKey: apiKey.trim(), models: { fast: modelFast.trim() || undefined, deep: modelDeep.trim() || undefined } });
      setBusy(false);
      if (result.ok) onClose();
      else setSubmitError(result.error);
      return;
    }
    const result = saveSettings({ provider, apiKey, modelFast, modelDeep, demoPasscode: passcode });
    if (result.ok) onClose();
    else setSubmitError(result.error);
  }

  function onClear() {
    clearSettings();
    setApiKey('');
    setModelFast('');
    setModelDeep('');
    setPasscode('');
    setSubmitError(null);
  }

  const shownError = keyError ?? submitError;
  const labelClass = 'text-meta font-medium text-fg';
  const loginHref = `/api/auth/github/login?returnTo=${encodeURIComponent(window.location.pathname)}`;

  return (
    <ModalShell
      open
      onClose={onClose}
      size="md"
      title="Bring your own key"
      description="Powers indexing, extraction, solving and background processing."
      footer={
        <>
          {!isVertex && (
            <Button variant="danger" size="sm" className="mr-auto" onClick={onClear} disabled={!settings}>
              Clear Session Key
            </Button>
          )}
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          {!isVertex && (
            <Button type="submit" form="byok-settings-form" variant="primary" size="sm" disabled={!canSave}>
              {toAccount ? 'Save to account' : 'Save to session'}
            </Button>
          )}
        </>
      }
    >
      <form id="byok-settings-form" className="flex flex-col gap-5" onSubmit={(event) => void onSubmit(event)} noValidate>
        <fieldset className="flex flex-col gap-2">
          <legend className={`mb-2 ${labelClass}`}>Provider</legend>
          <SegmentedControl
            aria-label="LLM provider"
            fullWidth
            value={provider}
            onChange={changeProvider}
            options={PROVIDER_ORDER.map((id) => ({ value: id, label: DEFAULT_PROVIDER_MODELS[id].label }))}
          />
          <p className="text-meta text-fg-subtle">
            Fast · <span className="font-mono text-fg-muted">{models.fast}</span>
            <span className="ml-4">Deep · </span>
            <span className="font-mono text-fg-muted">{models.deep}</span>
          </p>
        </fieldset>

        {!isVertex && saved && (
          <SavedKeyCard
            credential={saved}
            vertexEntitled={entitlement.accountEntitled}
            onReplace={replaceSaved}
            onDelete={async () => {
              const result = await account.remove();
              if (result.ok) setNotice('Saved key deleted.');
              return result;
            }}
            onDeleted={() => keyInputRef.current?.focus()}
          />
        )}
        {notice && (
          <p role="status" className="text-meta text-fg-muted">
            {notice}
          </p>
        )}

        {isVertex ? (
          <MockCheckoutPanel entitlement={entitlement} signedIn={account.signedIn} savedKeyProvider={saved?.provider} />
        ) : (
          <div className="flex flex-col gap-2">
            <label htmlFor="byok-api-key" className={labelClass}>
              API key
            </label>
            <div className="relative">
              <Input
                id="byok-api-key"
                ref={keyInputRef}
                data-autofocus
                mono
                type={reveal ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                placeholder={KEY_PLACEHOLDERS[provider]}
                value={apiKey}
                invalid={Boolean(shownError)}
                aria-describedby="byok-key-feedback"
                onChange={(event) => {
                  setApiKey(event.target.value);
                  setSubmitError(null);
                }}
                className="pr-9"
              />
              <button
                type="button"
                onClick={() => setReveal((v) => !v)}
                aria-label={reveal ? 'Hide key' : 'Show key'}
                className="focus-ring absolute inset-y-0 right-0 flex w-9 items-center justify-center rounded-r-md text-fg-subtle hover:text-fg"
              >
                {reveal ? <EyeOff className="size-3.5" aria-hidden="true" /> : <Eye className="size-3.5" aria-hidden="true" />}
              </button>
            </div>
            <p id="byok-key-feedback" role={shownError ? 'alert' : undefined} className="min-h-4 text-meta text-danger">
              {shownError}
            </p>
            {account.status === 'signed_out' && (
              <p className="text-meta text-fg-subtle">
                <a href={loginHref} className="focus-ring rounded text-info underline-offset-2 hover:underline">
                  Sign in
                </a>{' '}
                to save a key for background processing.
              </p>
            )}
          </div>
        )}

        {!isVertex && account.signedIn && (
          <fieldset className="flex flex-col gap-2">
            <legend className={`mb-1 ${labelClass}`}>Keep this key</legend>
            {(
              [
                ['session', 'This tab only', 'Sent with each request and cleared when you close this tab.'],
                ['account', 'Save to my account for background processing', 'Encrypted at rest and used only to process your projects’ feedback while you’re away. Never shown again. Delete it any time.'],
              ] as const
            ).map(([value, title, hint]) => (
              <label key={value} className="flex cursor-pointer items-start gap-2">
                <input
                  type="radio"
                  name="byok-keep"
                  value={value}
                  checked={keep === value}
                  onChange={() => setKeep(value)}
                  aria-describedby={`byok-keep-${value}`}
                  className="mt-0.5 accent-info-solid"
                />
                <span className="flex flex-col">
                  <span className="text-[13px] text-fg">{title}</span>
                  <span id={`byok-keep-${value}`} className="text-meta text-fg-subtle">
                    {hint}
                  </span>
                </span>
              </label>
            ))}
            {toAccount && saved && saved.provider !== provider && (
              <p className="text-meta text-fg-subtle">Replaces your saved {DEFAULT_PROVIDER_MODELS[saved.provider].label} key.</p>
            )}
          </fieldset>
        )}

        <details open={advancedOpen} className="group/adv">
          <summary className="focus-ring inline-flex cursor-pointer list-none items-center gap-1 rounded text-meta font-medium text-fg-muted transition-colors hover:text-fg">
            <ChevronRight className="size-3.5 transition-transform group-open/adv:rotate-90" aria-hidden="true" />
            {isVertex ? 'Advanced: models' : 'Advanced: models & reviewer passcode'}
          </summary>
          <div className="mt-3 flex flex-col gap-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="flex flex-col gap-2">
                <label htmlFor="byok-model-fast" className={labelClass}>
                  Fast model <span className="font-normal text-fg-subtle">(optional)</span>
                </label>
                <Input
                  id="byok-model-fast"
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={models.fast}
                  value={modelFast}
                  onChange={(event) => setModelFast(event.target.value)}
                />
              </div>
              <div className="flex flex-col gap-2">
                <label htmlFor="byok-model-deep" className={labelClass}>
                  Deep model <span className="font-normal text-fg-subtle">(optional)</span>
                </label>
                <Input
                  id="byok-model-deep"
                  mono
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={models.deep}
                  value={modelDeep}
                  onChange={(event) => setModelDeep(event.target.value)}
                />
              </div>
            </div>

            {!isVertex && (
              <div className="flex flex-col gap-2">
                <label htmlFor="byok-passcode" className={labelClass}>
                  Reviewer demo passcode <span className="font-normal text-fg-subtle">(optional)</span>
                </label>
                <Input
                  id="byok-passcode"
                  mono
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="Unlocks the rate-limited fallback key"
                  value={passcode}
                  onChange={(event) => setPasscode(event.target.value)}
                />
              </div>
            )}
          </div>
        </details>

        {!isVertex && (
          <div role="note" className="flex gap-2.5 rounded-xl bg-surface-sunken p-3">
            <Info className="mt-0.5 size-3.5 shrink-0 text-fg-subtle" aria-hidden="true" />
            <p className="text-meta text-fg-muted">
              <span className="font-medium text-fg">Claude Code / Max.</span> SignalSpec never asks for, stores, or proxies{' '}
              <code className="font-mono text-fg">claude.ai</code> consumer OAuth session tokens (
              <code className="font-mono text-fg">CLAUDE_CODE_OAUTH_TOKEN</code>). Claude Max / Team subscribers can use
              Anthropic Console API key credits here, while Stage 5 hands off directly to your local{' '}
              <code className="font-mono text-fg">claude</code> CLI.
            </p>
          </div>
        )}

        {!isVertex && (
          <p className="flex items-center gap-2 text-meta text-fg-subtle">
            <Lock className="size-3 shrink-0" aria-hidden="true" />
            {toAccount
              ? 'Encrypted on our server · never shown again or logged'
              : 'Stored in this browser tab’s sessionStorage only · never persisted or logged'}
          </p>
        )}
      </form>
    </ModalShell>
  );
}
