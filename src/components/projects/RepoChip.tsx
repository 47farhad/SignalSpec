import { LoaderCircle } from 'lucide-react';
import { parseRepoPath } from '@/lib/engine';
import { cn } from '@/components/ui';
import type { RepoIndexStatus } from '@/hooks/useProjects';

/** Splits a mapped-module / impacted-file path into its repo (the primary repo when unqualified) and repo-relative path. */
export function splitRepoPath(rawPath: string, primaryRepo: string, repoFullName?: string) {
  const parsed = parseRepoPath(rawPath, primaryRepo);
  return { repoFullName: repoFullName ?? parsed.repoFullName ?? primaryRepo, path: parsed.path };
}

export interface RepoChipProps {
  /** Canonical `owner/repo`. */
  repoFullName: string;
  className?: string;
}

/** Neutral mono repo label: repo context is text, never color. */
export function RepoChip({ repoFullName, className }: RepoChipProps) {
  if (!repoFullName) return null;
  return (
    <span
      title={repoFullName}
      className={cn('inline-block max-w-full truncate rounded bg-surface-hover px-1 align-baseline font-mono text-2xs text-fg-muted', className)}
    >
      {repoFullName.split('/')[1] ?? repoFullName}
    </span>
  );
}

const STATUS_LABELS: Record<RepoIndexStatus, string> = {
  indexed: 'Indexed',
  indexing: 'Indexing',
  not_indexed: 'Not indexed',
  failed: 'Indexing failed',
};

/** 6px dot (12px spinner while indexing) with a screen-reader label; words stay out of the way. */
export function RepoStatusDot({ status, className }: { status: RepoIndexStatus; className?: string }) {
  return (
    <span className={cn('inline-flex size-3 shrink-0 items-center justify-center', className)}>
      {status === 'indexing' ? (
        <LoaderCircle className="size-3 animate-spin text-info" aria-hidden="true" />
      ) : (
        <span
          aria-hidden="true"
          className={cn(
            'size-1.5 rounded-full',
            status === 'indexed' && 'bg-success-solid',
            status === 'failed' && 'bg-danger-solid',
            status === 'not_indexed' && 'ring-1 ring-fg-faint',
          )}
        />
      )}
      <span className="sr-only">{STATUS_LABELS[status]}</span>
    </span>
  );
}
