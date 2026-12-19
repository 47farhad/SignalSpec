'use client';

import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, Check, FileText, Github } from 'lucide-react';
import { GITHUB_PUBLIC_REPO_REGEX, STAGE_1_LIMITS, TRY_LIMITS } from '@/lib/constants';
import { SAMPLE_FEEDBACK, SAMPLE_REPO_URL } from '@/data/sampleFeedback';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { Button, buttonClasses, cn } from '@/components/ui';

const REPO_ERROR = 'Use a public repo like https://github.com/owner/repo';
const TOO_LARGE_ERROR = 'That’s more than 150 KB. Paste a smaller batch.';
const GENERIC_ERROR = 'Something went wrong. Try again.';

const repoProblem = (url: string) => (url && !GITHUB_PUBLIC_REPO_REGEX.test(url) ? REPO_ERROR : null);

function countMessages(raw: string): number {
  const blocks = raw
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  if (blocks.length > 1) return blocks.length;
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean).length;
}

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

  const trimmedLength = text.trim().length;
  const tooLarge = new TextEncoder().encode(text).length > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES;
  const ready = trimmedLength >= TRY_LIMITS.MIN_FEEDBACK_CHARS && !tooLarge && !busy;
  const repoTrimmed = repo.trim();
  const repoValid = Boolean(repoTrimmed) && !repoProblem(repoTrimmed);
  const messageCount = trimmedLength > 0 ? countMessages(text) : 0;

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
    <div id="try" className="w-full scroll-mt-24">
      <form
        onSubmit={(event) => void onSubmit(event)}
        noValidate
        className={cn(
          'overflow-hidden rounded-[18px] border border-line-strong/80 bg-surface shadow-overlay',
          'transition-[border-color,box-shadow] duration-200',
          'focus-within:border-info-solid/55 focus-within:shadow-[0_0_0_3px_rgba(37,99,235,0.12),0_12px_32px_-8px_rgba(28,25,23,0.14),0_28px_56px_-24px_rgba(28,25,23,0.18)]',
        )}
      >
        {/* Top bar */}
        <div className="flex items-center justify-between gap-3 border-b border-line bg-surface-raised px-4 py-2.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <label htmlFor={`${ids}-text`} className="shrink-0 text-[13px] font-medium tracking-[-0.005em] text-fg">
              Customer feedback
            </label>
            {trimmedLength > 0 && (
              <span className="truncate text-meta">
                {ready ? (
                  <span className="inline-flex items-center gap-1 text-success">
                    <Check className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="font-mono tabular-nums">{messageCount}</span>{' '}
                    {messageCount === 1 ? 'message' : 'messages'}
                  </span>
                ) : !tooLarge ? (
                  <span className="font-mono tabular-nums text-fg-subtle">
                    {trimmedLength}/{TRY_LIMITS.MIN_FEEDBACK_CHARS} min
                  </span>
                ) : null}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={loadSample}
            disabled={busy}
            className={cn(
              'focus-ring inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-line-strong/80 bg-surface px-2.5 text-meta font-medium text-fg-muted shadow-paper',
              'transition-colors hover:border-fg/30 hover:text-fg disabled:pointer-events-none disabled:opacity-50',
            )}
          >
            <FileText className="size-3.5 text-fg-subtle" aria-hidden="true" />
            Try with sample feedback
          </button>
        </div>

        {/* Flush textarea */}
        <div className="bg-surface">
          <textarea
            id={`${ids}-text`}
            rows={4}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste support chats, reviews, call notes… one message per line."
            className="block h-[116px] w-full resize-none bg-transparent px-4 py-3.5 text-[14px] leading-6 text-fg placeholder:text-fg-subtle/85 focus:outline-none sm:px-5 sm:py-4"
          />
        </div>

        {repoError && (
          <p id={`${ids}-repo-error`} role="alert" className="border-t border-danger-line bg-danger-bg px-4 py-2 text-meta text-danger sm:px-5">
            {repoError}
          </p>
        )}

        {shownError && (
          <p role="alert" className="border-t border-danger-line bg-danger-bg px-4 py-2.5 text-[13px] text-danger sm:px-5">
            {shownError}
          </p>
        )}

        {/* Unified bottom bar: optional repo on left, actions on right */}
        <div className="flex flex-col gap-3 border-t border-line bg-surface-raised px-4 py-3 sm:px-5 lg:flex-row lg:items-center lg:gap-4">
          <div
            className={cn(
              'flex min-w-0 flex-1 items-center gap-2 rounded-lg border bg-surface px-3 py-1.5 transition-colors',
              repoError
                ? 'border-danger-line bg-danger-bg/60'
                : 'border-line focus-within:border-info-solid/55 focus-within:ring-2 focus-within:ring-info-solid/15',
            )}
          >
            <Github className={cn('size-3.5 shrink-0', repoError ? 'text-danger' : 'text-fg-subtle')} aria-hidden="true" />
            <label htmlFor={`${ids}-repo`} className="shrink-0 text-meta font-medium text-fg-muted">
              GitHub repo
              <span className="sr-only"> (optional)</span>
            </label>
            <input
              id={`${ids}-repo`}
              type="url"
              inputMode="url"
              autoComplete="off"
              spellCheck={false}
              placeholder="https://github.com/owner/repo"
              value={repo}
              aria-invalid={Boolean(repoError) || undefined}
              aria-describedby={repoError ? `${ids}-repo-error` : undefined}
              onChange={(event) => {
                setRepo(event.target.value);
                setRepoError(null);
              }}
              onBlur={() => setRepoError(repoProblem(repo.trim()))}
              className="min-w-0 flex-1 bg-transparent font-mono text-meta text-fg placeholder:text-fg-subtle/75 focus:outline-none"
            />
            {repoValid ? (
              <Check className="size-3.5 shrink-0 text-success" aria-hidden="true" />
            ) : (
              <span className="hidden shrink-0 rounded bg-surface-hover px-1.5 py-0.5 text-2xs text-fg-subtle sm:inline">
                optional
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
            <Link href="/projects/demo-dub?entry=demo" className={cn(buttonClasses('ghost', 'sm'), 'text-fg-muted hover:text-fg')}>
              Explore a demo project
            </Link>
            <Button
              ref={submitRef}
              type="submit"
              variant="primary"
              size="md"
              disabled={!ready}
              className="group h-9 rounded-lg px-4 text-[13.5px] disabled:bg-surface-hover disabled:text-fg-subtle disabled:opacity-100 disabled:shadow-[inset_0_0_0_1px_#D6D3CC]"
            >
              {busy ? 'Setting up…' : 'See what to build'}
              {!busy && (
                <ArrowRight className="size-4 transition-transform duration-150 ease-snappy group-hover:translate-x-0.5" aria-hidden="true" />
              )}
            </Button>
          </div>
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {sampleLoads > 0 && 'Sample loaded: 10 messages from Dub customers.'}
        </p>
      </form>

      <p className="mt-3 px-1 text-meta text-fg-subtle">
        Free · no sign-up · your first spec is on us
      </p>
    </div>
  );
}
