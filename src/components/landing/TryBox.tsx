'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { GITHUB_PUBLIC_REPO_REGEX, STAGE_1_LIMITS, TRY_LIMITS } from '@/lib/constants';
import { SAMPLE_FEEDBACK, SAMPLE_REPO_URL } from '@/data/sampleFeedback';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { Button, Card, Input, buttonClasses } from '@/components/ui';

const REPO_ERROR = 'Use a public repo like https://github.com/owner/repo';
const TOO_LARGE_ERROR = 'That’s more than 150 KB. Paste a smaller batch.';
const GENERIC_ERROR = 'Something went wrong. Try again.';

const repoProblem = (url: string) => (url && !GITHUB_PUBLIC_REPO_REGEX.test(url) ? REPO_ERROR : null);

/** Landing hero: paste feedback (and optionally a public repo), then start the first-run analysis. */
export function TryBox() {
  const router = useRouter();
  const ids = useId();
  const submitRef = useRef<HTMLButtonElement>(null);
  const [text, setText] = useState('');
  const [repo, setRepo] = useState('');
  const [repoError, setRepoError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sampleLoads, setSampleLoads] = useState(0);

  const tooLarge = new TextEncoder().encode(text).length > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES;
  const ready = text.trim().length >= TRY_LIMITS.MIN_FEEDBACK_CHARS && !tooLarge && !busy;

  function loadSample() {
    setText(SAMPLE_FEEDBACK);
    setRepo(SAMPLE_REPO_URL);
    setRepoError(null);
    setError(null);
    setSampleLoads((n) => n + 1);
  }

  // Focus after the sample enables the button; a disabled button can't take focus.
  useEffect(() => {
    if (sampleLoads) submitRef.current?.focus();
  }, [sampleLoads]);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const repoUrl = repo.trim();
    const problem = repoProblem(repoUrl);
    setRepoError(problem);
    if (!ready || problem) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/try', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rawText: text, ...(repoUrl ? { repoUrl } : {}) }),
      });
      const body = (await res.json().catch(() => null)) as { projectId?: string; error?: string } | null;
      if (res.status === 201 && body?.projectId) {
        router.push(`/projects/${encodeURIComponent(body.projectId)}?entry=try`);
        return;
      }
      setBusy(false);
      if (res.status === 402) openUpgrade({ variant: 'feature', feature: 'projects', resume: '/' });
      else setError(body?.error || GENERIC_ERROR);
    } catch {
      setBusy(false);
      setError(GENERIC_ERROR);
    }
  }

  const shownError = tooLarge ? TOO_LARGE_ERROR : error;

  return (
    <Card id="try" className="w-full max-w-2xl scroll-mt-24 p-5 shadow-raised sm:p-6">
      <form onSubmit={(event) => void onSubmit(event)} noValidate className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <label htmlFor={`${ids}-text`} className="text-[13px] font-medium text-fg">
            Customer feedback
          </label>
          <textarea
            id={`${ids}-text`}
            rows={7}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste support chats, reviews, call notes… one message per line."
            className="focus-ring w-full resize-y rounded-md bg-surface-sunken px-3 py-2.5 text-[13px] leading-5 text-fg shadow-[inset_0_0_0_1px_#D6D3CC] transition-shadow placeholder:text-fg-subtle hover:shadow-[inset_0_0_0_1px_#A8A29E] focus:shadow-[inset_0_0_0_1px_#2563EB,0_0_0_3px_rgba(37,99,235,0.15)] focus:outline-none"
          />
        </div>

        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
          <label htmlFor={`${ids}-repo`} className="shrink-0 text-[13px] text-fg-muted">
            GitHub repo <span className="text-fg-subtle">(optional)</span>
          </label>
          <Input
            id={`${ids}-repo`}
            mono
            type="url"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="https://github.com/owner/repo"
            value={repo}
            invalid={Boolean(repoError)}
            aria-describedby={repoError ? `${ids}-repo-error` : undefined}
            onChange={(event) => {
              setRepo(event.target.value);
              setRepoError(null);
            }}
            onBlur={() => setRepoError(repoProblem(repo.trim()))}
          />
        </div>
        {repoError && (
          <p id={`${ids}-repo-error`} role="alert" className="-mt-2 text-meta text-danger">
            {repoError}
          </p>
        )}

        {shownError && (
          <p role="alert" className="rounded-md border border-danger-line bg-danger-bg px-3 py-2 text-[13px] text-danger">
            {shownError}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button ref={submitRef} type="submit" variant="primary" size="lg" disabled={!ready}>
            {busy ? 'Setting up…' : 'See what to build'}
            {!busy && <ArrowRight className="size-4" aria-hidden="true" />}
          </Button>
          <div className="flex flex-wrap items-center gap-x-1 gap-y-1">
            <Button variant="ghost" size="sm" onClick={loadSample} disabled={busy}>
              Try with sample feedback
            </Button>
            <span aria-hidden="true" className="text-fg-faint">
              ·
            </span>
            <Link href="/projects/demo-dub?entry=demo" className={buttonClasses('ghost', 'sm')}>
              Explore a demo project
            </Link>
          </div>
        </div>

        <p className="text-meta text-fg-subtle">Free · no sign-up · your first spec is on us</p>
        <p role="status" aria-live="polite" className="sr-only">
          {sampleLoads > 0 && 'Sample loaded: 10 messages from Dub customers.'}
        </p>
      </form>
    </Card>
  );
}
