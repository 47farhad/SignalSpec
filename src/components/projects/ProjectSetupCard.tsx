'use client';

import type { ReactNode } from 'react';
import { Check, Circle } from 'lucide-react';
import type { ProjectRepoRef } from '@/types/signalspec';
import { Button, Card, MonoText, cn } from '@/components/ui';
import { useBYOKKeys } from '@/hooks/useBYOKKeys';
import { repoRunKey, repoStatus, useRequiredProjects } from '@/hooks/useProjects';
import { SSEProgressRail } from '@/components/workspace/SSEProgressRail';
import { RepoStatusDot } from './RepoChip';

export interface ProjectSetupCardProps {
  projectId: string;
  repos: ProjectRepoRef[];
  /** A feedback run exists: the getting-started checklist is done. */
  hasRun: boolean;
  /** "On · via …" once background processing is configured; `null` while it is off. */
  background: string | null;
  onOpenSettings: () => void;
  onAddFeedback: () => void;
}

function Step({ done, label, detail, action }: { done: boolean; label: string; detail?: string; action?: ReactNode }) {
  return (
    <li className="flex items-center gap-3 py-2">
      <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-full', done ? 'bg-success-bg text-success' : 'text-fg-faint')}>
        {done ? <Check className="size-3" strokeWidth={3} aria-hidden="true" /> : <Circle className="size-3" aria-hidden="true" />}
      </span>
      <span className="text-[13px] text-fg">{label}</span>
      {detail && <span className="text-meta tabular-nums text-fg-subtle">{detail}</span>}
      {action && <span className="ml-auto">{action}</span>}
    </li>
  );
}

/** Getting-started checklist plus per-repo indexing status; replaces the old single-repo "Index this repository" card. */
export function ProjectSetupCard({ projectId, repos, hasRun, background, onOpenSettings, onAddFeedback }: ProjectSetupCardProps) {
  const { indexRuns, indexRepo, indexStream, activeIndexKey, hasCredentials } = useRequiredProjects();
  const { openBYOKModal } = useBYOKKeys();
  const rows = repos.map((repo) => ({ repo, status: repoStatus(projectId, repo, indexRuns) }));
  const pending = rows.filter((r) => r.status !== 'indexed');
  const ready = rows.length - pending.length;
  const showRail = activeIndexKey !== null && rows.some((r) => repoRunKey(projectId, r.repo.repoFullName) === activeIndexKey);

  if (hasRun && pending.length === 0) return null;

  return (
    <Card className="flex flex-col gap-6 p-6">
      {!hasRun && (
        <section aria-labelledby="getting-started-title">
          <h2 id="getting-started-title" className="font-display text-display-sm font-medium text-fg">
            Getting started
          </h2>
          <ul className="mt-2 divide-y divide-line">
            <Step done label="Project created" />
            <Step
              done={repos.length > 0}
              label="Repositories added"
              action={
                repos.length === 0 && (
                  <Button size="sm" variant="secondary" onClick={onOpenSettings}>
                    Add repositories
                  </Button>
                )
              }
            />
            <Step done={repos.length > 0 && pending.length === 0} label="Repositories indexed" detail={repos.length > 0 ? `${ready} of ${repos.length} ready` : undefined} />
            <Step
              done={false}
              label="Feedback added"
              action={
                hasCredentials ? (
                  <Button size="sm" variant="primary" onClick={onAddFeedback} disabled={ready === 0} title={ready === 0 ? 'Index at least one repository first.' : undefined}>
                    Add feedback
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" onClick={openBYOKModal}>
                    Configure BYOK Key
                  </Button>
                )
              }
            />
            <Step
              done={background !== null}
              label={background === null ? 'Turn on background processing' : 'Background processing'}
              detail={background ?? 'Save a key or unlock Vertex AI so new feedback becomes issues while you’re away.'}
              action={
                background === null && (
                  <Button size="sm" variant="secondary" onClick={openBYOKModal}>
                    Set up
                  </Button>
                )
              }
            />
          </ul>
        </section>
      )}

      {pending.length > 0 && (
        <section aria-labelledby="indexing-title">
          <h2 id="indexing-title" className="text-[13px] font-semibold text-fg">
            Indexing repositories
          </h2>
          <ul className="mt-2 divide-y divide-line">
            {pending.map(({ repo, status }) => {
              const run = indexRuns[repoRunKey(projectId, repo.repoFullName)];
              return (
                <li key={repo.repoFullName} className="flex items-center gap-3 py-2">
                  <RepoStatusDot status={status} />
                  <MonoText truncate className="min-w-0 text-[13px]" title={repo.repoFullName}>
                    {repo.repoFullName}
                  </MonoText>
                  <span className={cn('ml-auto shrink-0 text-meta', status === 'failed' ? 'text-danger' : 'text-fg-subtle')}>
                    {status === 'failed' ? `Indexing failed${run?.message ? ` — ${run.message}` : ''}` : status === 'indexing' ? 'Indexing…' : 'Not indexed'}
                  </span>
                  {(status === 'failed' || status === 'not_indexed') &&
                    (hasCredentials ? (
                      <Button size="sm" variant="secondary" onClick={() => indexRepo(projectId, repo)}>
                        {status === 'failed' ? 'Retry' : 'Index'}
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" onClick={openBYOKModal}>
                        Configure BYOK Key
                      </Button>
                    ))}
                </li>
              );
            })}
          </ul>
          {showRail && (
            <SSEProgressRail
              className="mt-3"
              isStreaming={indexStream.isStreaming}
              progress={indexStream.progress}
              completedStages={indexStream.completedStages}
              error={indexStream.error}
              onCancel={indexStream.cancelStream}
              onConfigureKey={openBYOKModal}
            />
          )}
        </section>
      )}
    </Card>
  );
}
