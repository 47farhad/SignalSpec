import type { ClusterScoreResult, EffortBreakdown, SignalType, StrategyLens } from '@/types/signalspec';

const SEVERITY_ORDER: readonly SignalType[] = [
  'churn_risk',
  'blocker',
  'workflow_friction',
  'feature_request',
];

function severityPart(type: SignalType, count: number): string {
  switch (type) {
    case 'churn_risk':
      return `${count} critical`;
    case 'blocker':
      return `${count} blocked`;
    case 'workflow_friction':
      return `${count} with friction`;
    case 'feature_request':
      return `${count} ${count === 1 ? 'request' : 'requests'}`;
  }
}

function sizeWord(score: number): 'small' | 'medium' | 'large' | 'major' {
  if (score <= 1.5) return 'small';
  if (score <= 2.5) return 'medium';
  if (score <= 3.5) return 'large';
  return 'major';
}

/** Plain-language fix size label from deterministic effort score and stage. */
export function fixSizeLabel(effort: Pick<EffortBreakdown, 'score' | 'stage'>): string {
  const size = sizeWord(effort.score);
  return effort.stage === 'verified' ? `${size} fix` : `likely ${size} fix`;
}

/** Single-sentence queue reason line built from deterministic score fields. */
export function describeCluster(score: ClusterScoreResult): string {
  const parts: string[] = [
    `${score.effectiveAccountCount} ${score.effectiveAccountCount === 1 ? 'customer' : 'customers'}`,
  ];

  let severityShown = 0;
  for (const type of SEVERITY_ORDER) {
    const count = score.accountsBySeverity[type] ?? 0;
    if (count > 0 && severityShown < 2) {
      parts.push(severityPart(type, count));
      severityShown += 1;
    }
  }

  if (score.enterpriseAccountCount > 0) {
    parts.push(`${score.enterpriseAccountCount} enterprise`);
  }

  parts.push(fixSizeLabel(score.effort));
  return parts.join(' · ');
}

/** Deterministic explanation for why a cluster moved after a focus change. */
export function rankMoveReason(
  prevLens: StrategyLens,
  nextLens: StrategyLens,
  score: ClusterScoreResult,
  delta: number,
): string | null {
  if (prevLens === nextLens || delta === 0) return null;
  const movedUp = delta > 0;

  if (nextLens === 'stop_churn') {
    if (!movedUp) return 'effort no longer counts';
    const severe =
      (score.accountsBySeverity.churn_risk ?? 0) + (score.accountsBySeverity.blocker ?? 0);
    return severe > 0 ? `${severe} critical/blocked count more` : 'effort no longer counts';
  }

  if (nextLens === 'quick_wins') {
    return movedUp ? 'small fix counts more' : 'larger fix counts against it';
  }

  if (nextLens === 'key_accounts') {
    if (movedUp) {
      return score.enterpriseAccountCount > 0
        ? `${score.enterpriseAccountCount} enterprise count double`
        : null;
    }
    return score.enterpriseAccountCount === 0 ? 'no enterprise customers' : null;
  }

  return 'balanced pain and effort';
}
