'use client';

import { useId, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { TryResponse } from '@/types/signalspec';
import { GITHUB_PUBLIC_REPO_REGEX } from '@/lib/constants';
import { openUpgrade, paymentRequiredDetail } from '@/components/billing/openUpgrade';
import { Button, Input, ModalShell } from '@/components/ui';

const REPO_ERROR = 'Use a public repo like https://github.com/owner/repo';
const GENERIC_ERROR = 'Something went wrong. Try again.';

export interface ConnectRepoDialogProps {
  open: boolean;
  onClose: () => void;
  /** The repo-less project whose feedback is re-analysed with the repo. */
  projectId: string;
}

/** Re-runs a repo-less project's analysis in a new project that has a public repo attached (`POST /api/try { fromProjectId }`). */
export function ConnectRepoDialog({ open, onClose, projectId }: ConnectRepoDialogProps) {
  const router = useRouter();
  const inputId = useId();
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const base = `/projects/${encodeURIComponent(projectId)}`;

  async function submit() {
    const repoUrl = repo.trim();
    if (busy) return;
    if (!GITHUB_PUBLIC_REPO_REGEX.test(repoUrl)) {
      setError(REPO_ERROR);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/try', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromProjectId: projectId, repoUrl }),
      });
      const body = (await res.json().catch(() => null)) as (Partial<TryResponse> & { error?: string }) | null;
      if (res.status === 201 && body?.projectId) {
        router.push(`/projects/${encodeURIComponent(body.projectId)}?entry=try`);
        return;
      }
      const upgrade = res.status === 402 ? paymentRequiredDetail(body, base) : null;
      if (upgrade) {
        onClose();
        openUpgrade(upgrade);
      } else setError(body?.error || GENERIC_ERROR);
    } catch {
      setError(GENERIC_ERROR);
    }
    setBusy(false);
  }

  return (
    <ModalShell
      open={open}
      onClose={onClose}
      size="sm"
      title="Which repo should the spec use?"
      description="SignalSpec reads the repo (read-only) to name the real files each fix touches. We’ll re-rank your issues with your code in view."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy || !repo.trim()}>
            {busy ? 'Setting up…' : 'Re-run with this repo'}
          </Button>
        </>
      }
    >
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void submit();
        }}
        noValidate
        className="flex flex-col gap-2"
      >
        <label htmlFor={inputId} className="text-[13px] font-medium text-fg">
          Public GitHub repo
        </label>
        <Input
          id={inputId}
          data-autofocus
          mono
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://github.com/owner/repo"
          value={repo}
          invalid={Boolean(error)}
          onChange={(event) => {
            setRepo(event.target.value);
            setError(null);
          }}
        />
        {error && (
          <p role="alert" className="text-meta text-danger">
            {error}
          </p>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            openUpgrade({ variant: 'feature', feature: 'private_repos', resume: `${base}?resume=private-repo` });
          }}
          className="focus-ring mt-1 self-start rounded text-meta text-info underline-offset-2 hover:underline"
        >
          Private repo? That’s on Pro.
        </button>
      </form>
    </ModalShell>
  );
}
