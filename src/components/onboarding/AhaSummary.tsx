'use client';

import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import type { BillingStatus, ClusterScoreResult, OpportunityCluster, SignalType, SignalUnit } from '@/types/signalspec';
import { Badge, Button, Card, MonoText, cn, type BadgeTone } from '@/components/ui';
import { CreditMeter } from '@/components/billing/CreditMeter';
import { openUpgrade } from '@/components/billing/openUpgrade';
import { CitationChip } from '@/components/evidence/CitationChip';
import { splitRepoPath } from '@/components/projects/RepoChip';

const TOP_ISSUES = 3;
const MAX_FILES = 2;

/** Most severe first: also the tie-break for the dominant type. */
const TYPE_BADGES: Record<SignalType, { label: string; tone: BadgeTone }> = {
  churn_risk: { label: 'Churn risk', tone: 'warning' },
  blocker: { label: 'Blocker', tone: 'warning' },
  workflow_friction: { label: 'Workflow friction', tone: 'neutral' },
  feature_request: { label: 'Feature request', tone: 'info' },
};
const TYPE_ORDER = Object.keys(TYPE_BADGES) as SignalType[];

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const usable = (signal: SignalUnit | undefined): signal is SignalUnit => Boolean(signal?.verified && !signal.excluded);

function dominantType(signals: SignalUnit[]): SignalType | null {
  const count = (type: SignalType) => signals.filter((s) => s.type === type).length;
  const best = TYPE_ORDER.reduce((a, b) => (count(b) > count(a) ? b : a));
  return count(best) > 0 ? best : null;
}

export interface AhaSummaryProps {
  projectId: string;
  /** Issues ranked under the active lens. */
  rankedClusters: ClusterScoreResult[];
  clusters: OpportunityCluster[];
  signalsById: Record<string, SignalUnit>;
  /** Verified, non-excluded signals in the run. */
  quoteCount: number;
  primaryRepoFullName: string;
  hasRepo: boolean;
  isPro: boolean;
  billing: BillingStatus | null;
  usingOwnKey: boolean;
  onSelectCitation: (signalId: string) => void;
  onConnectRepo: () => void;
  /** The demo project hides the meter and the Pro upsell. */
  demo?: boolean;
  /** `start-here` renders a single calm card for the #1 issue with no upsell or credit meter. */
  variant?: 'list' | 'start-here';
  className?: string;
}

/** First-value screen: the top issues with a verbatim quote, score and files, and one clear next step per issue. */
export function AhaSummary({
  projectId,
  rankedClusters,
  clusters,
  signalsById,
  quoteCount,
  primaryRepoFullName,
  hasRepo,
  isPro,
  billing,
  usingOwnKey,
  onSelectCitation,
  onConnectRepo,
  demo = false,
  variant = 'list',
  className,
}: AhaSummaryProps) {
  const router = useRouter();
  const clustersById = new Map(clusters.map((c) => [c.id, c]));
  const stats = { issues: rankedClusters.length, quotes: quoteCount };
  const watching = isPro && hasRepo;

  if (variant === 'start-here') {
    const topScore = rankedClusters[0];
    const topCluster = topScore ? clustersById.get(topScore.clusterId) : undefined;
    if (!topScore || !topCluster) return null;
    const signals = topCluster.signalIds.map((id) => signalsById[id]).filter(usable);
    const quote = signals[0];
    const type = dominantType(signals);
    const openIssue = () => router.push(`/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(topCluster.id)}`);
    return (
      <section aria-label="Start here" data-aha-issue={topCluster.id} className={className}>
        <Card className="flex flex-col gap-4 p-6 sm:p-7">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <p className="text-meta font-medium text-fg-subtle">Start here</p>
              <h2 className="mt-1 font-display text-display-sm font-medium text-fg">{topCluster.title}</h2>
            </div>
          </div>
          {quote && (
            <figure>
              <blockquote className="quote">“{quote.verbatimQuote}”</blockquote>
              <figcaption className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-meta text-fg-subtle">
                <span>— {quote.authorId ?? quote.sourceLabel}</span>
                <span aria-hidden="true">·</span>
                <CitationChip signalId={quote.id} signal={quote} onSelect={onSelectCitation} />
              </figcaption>
            </figure>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <p className="text-meta text-fg-muted">
              <span className="tabular-nums">{plural(topScore.effectiveAccountCount, 'account')}</span>
              {type && ` · ${TYPE_BADGES[type].label}`}
              {' · '}
              <MonoText tone="muted" className="text-meta" title="Priority score">
                P {topScore.priorityScore.toFixed(2)}
              </MonoText>
            </p>
            <Button variant="primary" onClick={openIssue}>
              Open issue
              <ArrowRight className="size-3.5" aria-hidden="true" />
            </Button>
          </div>
        </Card>
      </section>
    );
  }

  const ship = (clusterId: string) =>
    hasRepo
      ? router.push(`/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(clusterId)}?resume=solve`)
      : onConnectRepo();
  const watch = () =>
    openUpgrade({ variant: 'feature', feature: 'background', resume: `/projects/${encodeURIComponent(projectId)}?resume=watch`, stats });

  return (
    <section aria-label="Your top issues" className={cn('flex flex-col gap-5', className)}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-display text-display-sm font-medium text-fg">
            {`${plural(stats.issues, 'issue')} from ${plural(stats.quotes, 'quote')}`}
          </h2>
          <p className="mt-1 text-meta text-fg-subtle">Ranked by how many customers each one costs you. Every quote is verbatim.</p>
        </div>
        {!demo && <CreditMeter status={billing} usingOwnKey={usingOwnKey} />}
      </div>

      <ol className="flex flex-col gap-4">
        {rankedClusters.slice(0, TOP_ISSUES).map((score, index) => {
          const cluster = clustersById.get(score.clusterId);
          if (!cluster) return null;
          const signals = cluster.signalIds.map((id) => signalsById[id]).filter(usable);
          const quote = signals[0];
          const type = dominantType(signals);
          const files = cluster.mappedModules.map((m) => splitRepoPath(m, primaryRepoFullName).path);
          return (
            <li key={cluster.id} data-aha-issue={cluster.id}>
              <Card className="flex flex-col gap-3 p-5">
                <div className="flex items-start gap-3">
                  <span className="mt-0.5 w-6 shrink-0 font-mono text-meta tabular-nums text-fg-subtle">#{score.rank}</span>
                  <h3 className="min-w-0 flex-1 text-lead font-semibold text-fg">{cluster.title}</h3>
                  <MonoText tone="muted" className="shrink-0 text-[13px]" title="Priority score">
                    {score.priorityScore.toFixed(2)}
                  </MonoText>
                </div>

                <div className="flex flex-wrap items-center gap-2 pl-9 text-meta text-fg-muted">
                  <span className="tabular-nums">{plural(score.effectiveAccountCount, 'customer')}</span>
                  {type && <Badge tone={TYPE_BADGES[type].tone}>{TYPE_BADGES[type].label}</Badge>}
                </div>

                {quote && (
                  <figure className="pl-9">
                    <blockquote className="quote">“{quote.verbatimQuote}”</blockquote>
                    <figcaption className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-meta text-fg-subtle">
                      <span>— {quote.authorId ?? quote.sourceLabel}</span>
                      <span aria-hidden="true">·</span>
                      <CitationChip signalId={quote.id} signal={quote} onSelect={onSelectCitation} />
                    </figcaption>
                  </figure>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pl-9">
                  <div className="min-w-0 text-meta text-fg-subtle">
                    {files.length > 0 ? (
                      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="font-medium">Touches</span>
                        {files.slice(0, MAX_FILES).map((path) => (
                          <MonoText key={path} tone="muted" className="break-all text-2xs">
                            {path}
                          </MonoText>
                        ))}
                        {files.length > MAX_FILES && <MonoText tone="subtle" className="text-2xs">+{files.length - MAX_FILES}</MonoText>}
                      </p>
                    ) : (
                      !hasRepo && <p>Connect a repo to see the files this touches.</p>
                    )}
                  </div>
                  <Button variant={index === 0 ? 'primary' : 'secondary'} onClick={() => ship(cluster.id)}>
                    Ship this
                    <ArrowRight className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </Card>
            </li>
          );
        })}
      </ol>

      {rankedClusters.length > TOP_ISSUES && (
        <p className="text-meta text-fg-subtle">
          See all issues<span className="max-xl:hidden"> in the list</span>.
        </p>
      )}

      {!demo && !watching && (
        <div className="flex flex-col gap-3 rounded-paper bg-surface-sunken p-5">
          <div className="flex items-start justify-between gap-3">
            <p className="text-[13px] font-medium text-fg">Keep this list current</p>
            {!isPro && <Badge tone="info">Pro</Badge>}
          </div>
          <p className="max-w-[520px] text-meta text-fg-muted">
            {isPro
              ? 'Connect a repo to start watching.'
              : 'New feedback changes the ranking. Pro re-checks it every 15 minutes and tells you what changed since your last visit.'}
          </p>
          <div>
            <Button variant="secondary" onClick={isPro ? onConnectRepo : watch}>
              {isPro ? 'Connect a repo' : 'Watch my feedback'}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
