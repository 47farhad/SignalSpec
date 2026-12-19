import { describe, expect, it } from 'vitest';
import type { ClusterScoreResult, EffortBreakdown } from '@/types/signalspec';
import { describeCluster, fixSizeLabel, rankMoveReason } from '../rankReason';

function makeEffort(score: number, stage: EffortBreakdown['stage'] = 'provisional'): EffortBreakdown {
  return {
    score,
    stage,
    uniqueModuleCount: 2,
    baseScore: 1,
    touchesSchemaOrDb: false,
    touchesAuthOrBilling: false,
    spansFrontendAndBackend: false,
  };
}

function makeScore(overrides: Partial<ClusterScoreResult> = {}): ClusterScoreResult {
  return {
    clusterId: 'CL-01',
    lens: 'balanced',
    rank: 1,
    priorityScore: 10,
    weightedImpactSum: 14,
    effectiveAccountCount: 6,
    accountsBySeverity: {
      churn_risk: 2,
      blocker: 3,
      workflow_friction: 1,
      feature_request: 0,
    },
    enterpriseAccountCount: 1,
    effort: makeEffort(2.0),
    ...overrides,
  };
}

describe('fixSizeLabel', () => {
  it.each([
    [1.0, 'provisional', 'likely small fix'],
    [1.5, 'provisional', 'likely small fix'],
    [2.0, 'provisional', 'likely medium fix'],
    [2.5, 'provisional', 'likely medium fix'],
    [3.0, 'provisional', 'likely large fix'],
    [3.5, 'provisional', 'likely large fix'],
    [4.0, 'provisional', 'likely major fix'],
    [1.5, 'verified', 'small fix'],
    [2.5, 'verified', 'medium fix'],
    [3.5, 'verified', 'large fix'],
    [5.0, 'verified', 'major fix'],
  ] as const)('labels score %s (%s) as %s', (score, stage, expected) => {
    expect(fixSizeLabel({ score, stage })).toBe(expected);
  });
});

describe('describeCluster', () => {
  it('includes customer count, at most two severity parts, enterprise count, and fix size', () => {
    expect(describeCluster(makeScore())).toBe('6 customers · 2 critical · 3 blocked · 1 enterprise · likely medium fix');
  });

  it('handles singular customer/request and omits zero enterprise', () => {
    const score = makeScore({
      effectiveAccountCount: 1,
      accountsBySeverity: { churn_risk: 0, blocker: 0, workflow_friction: 0, feature_request: 1 },
      enterpriseAccountCount: 0,
      effort: makeEffort(1.0, 'verified'),
    });
    expect(describeCluster(score)).toBe('1 customer · 1 request · small fix');
  });

  it('shows friction and plural requests when higher severities are zero', () => {
    const score = makeScore({
      effectiveAccountCount: 4,
      accountsBySeverity: { churn_risk: 0, blocker: 0, workflow_friction: 2, feature_request: 2 },
      enterpriseAccountCount: 0,
    });
    expect(describeCluster(score)).toBe('4 customers · 2 with friction · 2 requests · likely medium fix');
  });
});

describe('rankMoveReason', () => {
  it('returns null when lens did not change or delta is zero', () => {
    expect(rankMoveReason('balanced', 'balanced', makeScore(), 1)).toBeNull();
    expect(rankMoveReason('balanced', 'stop_churn', makeScore(), 0)).toBeNull();
  });

  it('explains Biggest pain moves', () => {
    expect(rankMoveReason('balanced', 'stop_churn', makeScore(), 2)).toBe('5 critical/blocked count more');
    const noSevere = makeScore({
      accountsBySeverity: { churn_risk: 0, blocker: 0, workflow_friction: 2, feature_request: 1 },
    });
    expect(rankMoveReason('balanced', 'stop_churn', noSevere, 1)).toBe('effort no longer counts');
    expect(rankMoveReason('balanced', 'stop_churn', makeScore(), -1)).toBe('effort no longer counts');
  });

  it('explains Quick fixes moves', () => {
    expect(rankMoveReason('balanced', 'quick_wins', makeScore(), 1)).toBe('small fix counts more');
    expect(rankMoveReason('balanced', 'quick_wins', makeScore(), -2)).toBe('larger fix counts against it');
  });

  it('explains Key accounts moves and returns null when no rule fits', () => {
    expect(rankMoveReason('balanced', 'key_accounts', makeScore({ enterpriseAccountCount: 2 }), 2)).toBe(
      '2 enterprise count double',
    );
    expect(rankMoveReason('balanced', 'key_accounts', makeScore({ enterpriseAccountCount: 0 }), 1)).toBeNull();
    expect(rankMoveReason('balanced', 'key_accounts', makeScore({ enterpriseAccountCount: 0 }), -1)).toBe(
      'no enterprise customers',
    );
    expect(rankMoveReason('balanced', 'key_accounts', makeScore({ enterpriseAccountCount: 1 }), -1)).toBeNull();
  });

  it('explains Best value moves', () => {
    expect(rankMoveReason('stop_churn', 'balanced', makeScore(), 1)).toBe('balanced pain and effort');
    expect(rankMoveReason('quick_wins', 'balanced', makeScore(), -1)).toBe('balanced pain and effort');
  });
});
