'use client';

import { useState, type FormEvent } from 'react';
import { ChevronRight, Eye, EyeOff, Info, Lock } from 'lucide-react';
import type { LLMProviderId } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS } from '@/lib/constants';
import { Button, Input, ModalShell, SegmentedControl } from '@/components/ui';
import { useBYOKKeys, validateBYOKKey } from '@/hooks/useBYOKKeys';
import { useVertexEntitlement } from '@/hooks/useVertexEntitlement';
import { MockCheckoutPanel } from './MockCheckoutPanel';

const PROVIDER_ORDER: readonly LLMProviderId[] = ['anthropic', 'google', 'openai', 'vertex'];
const KEY_PLACEHOLDERS: Partial<Record<LLMProviderId, string>> = {
  anthropic: 'sk-ant-api…',
  google: 'AIza…',
  openai: 'sk-…',
};

export interface BYOKSettingsModalProps {
  open: boolean;
  onClose: () => void;
}

export function BYOKSettingsModal({ open, onClose }: BYOKSettingsModalProps) {
  if (!open) return null;
  return <BYOKSettingsForm onClose={onClose} />;
}

function BYOKSettingsForm({ onClose }: { onClose: () => void }) {
  const { settings, saveSettings, clearSettings } = useBYOKKeys();
  const [provider, setProvider] = useState<LLMProviderId>(settings?.provider ?? 'anthropic');
  const [apiKey, setApiKey] = useState(settings?.apiKey ?? '');
  const [modelFast, setModelFast] = useState(settings?.modelFast ?? '');
  const [modelDeep, setModelDeep] = useState(settings?.modelDeep ?? '');
  const [passcode, setPasscode] = useState(settings?.demoPasscode ?? '');
  const [reveal, setReveal] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const entitlement = useVertexEntitlement();
  // Advanced settings start open when any of them already has a value; never re-forced after the user toggles.
  const [advancedOpen] = useState(() => Boolean(settings?.modelFast || settings?.modelDeep || settings?.demoPasscode));

  const isVertex = provider === 'vertex';
  const models = DEFAULT_PROVIDER_MODELS[provider];
  const keyError = validateBYOKKey(apiKey);
  const canSave = isVertex
    ? entitlement.status === 'entitled'
    : !keyError && (apiKey.trim().length > 0 || passcode.trim().length > 0);

  function changeProvider(next: LLMProviderId) {
    setProvider(next);
    setModelFast('');
    setModelDeep('');
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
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

  return (
    <ModalShell
      open
      onClose={onClose}
      size="md"
      title="Bring your own key"
      description="Powers indexing, extraction and solving. Sent with each request, never stored on our servers."
      footer={
        <>
          <Button variant="danger" size="sm" className="mr-auto" onClick={onClear} disabled={!settings}>
            Clear Session Key
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="byok-settings-form" variant="primary" size="sm" disabled={!canSave}>
            Save to session
          </Button>
        </>
      }
    >
      <form id="byok-settings-form" className="flex flex-col gap-5" onSubmit={onSubmit} noValidate>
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

        {isVertex ? (
          <MockCheckoutPanel entitlement={entitlement} />
        ) : (
          <div className="flex flex-col gap-2">
            <label htmlFor="byok-api-key" className={labelClass}>
              API key
            </label>
            <div className="relative">
              <Input
                id="byok-api-key"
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
          </div>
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

        <p className="flex items-center gap-2 text-meta text-fg-subtle">
          <Lock className="size-3 shrink-0" aria-hidden="true" />
          Stored in this browser tab&apos;s sessionStorage only · never persisted or logged
        </p>
      </form>
    </ModalShell>
  );
}
