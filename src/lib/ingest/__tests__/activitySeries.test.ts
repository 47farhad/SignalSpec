import { describe, expect, it } from 'vitest';
import type { IngestChangeLogDoc, SignalUnit } from '@/types/signalspec';
import {
  buildActivitySeries,
  buildRecentEvents,
  buildSignalMix,
  dominantSignalType,
} from '@/lib/ingest/constraints';

function makeEntry(overrides: Partial<IngestChangeLogDoc> & Pick<IngestChangeLogDoc, 'id' | 'at'>): IngestChangeLogDoc {
  return {
    kind: 'batch',
    newSignals: 0,
    newIssueIds: [],
    grownByIssueId: {},
    ranksBefore: {},
    ranksAfter: {},
    ...overrides,
  };
}

describe('buildActivitySeries', () => {
  const now = new Date('2026-12-19T12:00:00.000Z');

  it('returns 14 zero-filled UTC days oldest first for an empty log', () => {
    const series = buildActivitySeries([], now);
    expect(series).toHaveLength(14);
    expect(series[0]).toEqual({ date: '2026-12-06', signals: 0, newIssues: 0 });
    expect(series[13]).toEqual({ date: '2026-12-19', signals: 0, newIssues: 0 });
    expect(series.every((d) => d.signals === 0 && d.newIssues === 0)).toBe(true);
  });

  it('ignores entries outside the 14-day window', () => {
    const series = buildActivitySeries(
      [
        makeEntry({ id: 'old', at: '2026-12-05T23:59:59.999Z', newSignals: 99, newIssueIds: ['CL-01'] }),
        makeEntry({ id: 'future', at: '2026-12-20T00:00:00.000Z', newSignals: 50, newIssueIds: ['CL-02'] }),
        makeEntry({ id: 'in-start', at: '2026-12-06T00:00:00.000Z', newSignals: 2, newIssueIds: ['CL-03'] }),
      ],
      now,
    );
    expect(series[0]).toEqual({ date: '2026-12-06', signals: 2, newIssues: 1 });
    expect(series.reduce((s, d) => s + d.signals, 0)).toBe(2);
    expect(series.reduce((s, d) => s + d.newIssues, 0)).toBe(1);
  });

  it('sums multiple entries occurring on the same UTC day', () => {
    const series = buildActivitySeries(
      [
        makeEntry({ id: 'e1', at: '2026-12-14T01:00:00.000Z', newSignals: 4, newIssueIds: ['CL-01'] }),
        makeEntry({ id: 'e2', at: '2026-12-14T22:30:00.000Z', newSignals: 8, newIssueIds: ['CL-02', 'CL-03'] }),
      ],
      now,
    );
    const day = series.find((d) => d.date === '2026-12-14');
    expect(day).toEqual({ date: '2026-12-14', signals: 12, newIssues: 3 });
  });

  it('ignores newSignals on rebuild entries while still counting newIssueIds', () => {
    const series = buildActivitySeries(
      [
        makeEntry({ id: 'b1', at: '2026-12-15T10:00:00.000Z', kind: 'batch', newSignals: 5, newIssueIds: ['CL-01'] }),
        makeEntry({ id: 'r1', at: '2026-12-15T11:00:00.000Z', kind: 'rebuild', newSignals: 42, newIssueIds: ['CL-02', 'CL-03'] }),
      ],
      now,
    );
    const day = series.find((d) => d.date === '2026-12-15');
    expect(day).toEqual({ date: '2026-12-15', signals: 5, newIssues: 3 });
  });

  it('respects UTC day boundaries regardless of time-of-day offset', () => {
    const lateUtc = new Date('2026-12-19T23:59:59.000Z');
    const series = buildActivitySeries(
      [
        makeEntry({ id: 'e-prev', at: '2026-12-18T23:59:59.999Z', newSignals: 3 }),
        makeEntry({ id: 'e-today', at: '2026-12-19T00:00:00.000Z', newSignals: 7 }),
      ],
      lateUtc,
    );
    expect(series[12]).toEqual({ date: '2026-12-18', signals: 3, newIssues: 0 });
    expect(series[13]).toEqual({ date: '2026-12-19', signals: 7, newIssues: 0 });
  });
});

function makeSignal(overrides: Partial<SignalUnit> & Pick<SignalUnit, 'id' | 'type'>): SignalUnit {
  return {
    sourceLabel: 'Ticket',
    verbatimQuote: 'quote',
    sourceOffset: [0, 5],
    verified: true,
    segment: 'default',
    sentiment: 'neutral',
    capabilityRelation: 'bug_in_existing_flow',
    mappedModules: ['src/a.ts'],
    authorId: 'acct-1',
    ...overrides,
  };
}

describe('buildSignalMix', () => {
  it('returns zeros for an empty list', () => {
    expect(buildSignalMix([])).toEqual({
      churn_risk: 0,
      blocker: 0,
      workflow_friction: 0,
      feature_request: 0,
      enterprise: 0,
    });
  });

  it('counts active signals by type and enterprise segment while ignoring unverified and excluded', () => {
    const mix = buildSignalMix([
      makeSignal({ id: 'S-1', type: 'churn_risk', segment: 'enterprise' }),
      makeSignal({ id: 'S-2', type: 'blocker', segment: 'default' }),
      makeSignal({ id: 'S-3', type: 'workflow_friction', segment: 'enterprise' }),
      makeSignal({ id: 'S-4', type: 'feature_request', segment: 'default' }),
      makeSignal({ id: 'S-5', type: 'churn_risk', verified: false, segment: 'enterprise' }),
      makeSignal({ id: 'S-6', type: 'blocker', excluded: true, segment: 'enterprise' }),
    ]);
    expect(mix).toEqual({
      churn_risk: 1,
      blocker: 1,
      workflow_friction: 1,
      feature_request: 1,
      enterprise: 2,
    });
  });
});

describe('dominantSignalType', () => {
  it('returns null when there are no active signals', () => {
    const map = new Map<string, SignalUnit>([
      ['S-1', makeSignal({ id: 'S-1', type: 'churn_risk', verified: false })],
      ['S-2', makeSignal({ id: 'S-2', type: 'blocker', excluded: true })],
    ]);
    expect(dominantSignalType([], map)).toBeNull();
    expect(dominantSignalType(['S-1', 'S-2', 'missing'], map)).toBeNull();
  });

  it('picks the most common active signal type and ignores excluded/unverified signals', () => {
    const map = new Map<string, SignalUnit>([
      ['S-1', makeSignal({ id: 'S-1', type: 'feature_request' })],
      ['S-2', makeSignal({ id: 'S-2', type: 'feature_request' })],
      ['S-3', makeSignal({ id: 'S-3', type: 'blocker' })],
      ['S-4', makeSignal({ id: 'S-4', type: 'churn_risk', excluded: true })],
      ['S-5', makeSignal({ id: 'S-5', type: 'churn_risk', verified: false })],
    ]);
    expect(dominantSignalType(['S-1', 'S-2', 'S-3', 'S-4', 'S-5'], map)).toBe('feature_request');
  });

  it('breaks ties by churn_risk > blocker > workflow_friction > feature_request', () => {
    const map = new Map<string, SignalUnit>([
      ['S-c', makeSignal({ id: 'S-c', type: 'churn_risk' })],
      ['S-b', makeSignal({ id: 'S-b', type: 'blocker' })],
      ['S-w', makeSignal({ id: 'S-w', type: 'workflow_friction' })],
      ['S-f', makeSignal({ id: 'S-f', type: 'feature_request' })],
    ]);
    expect(dominantSignalType(['S-f', 'S-w', 'S-b', 'S-c'], map)).toBe('churn_risk');
    expect(dominantSignalType(['S-f', 'S-w', 'S-b'], map)).toBe('blocker');
    expect(dominantSignalType(['S-f', 'S-w'], map)).toBe('workflow_friction');
  });
});

describe('buildRecentEvents', () => {
  it('returns empty array for empty log', () => {
    expect(buildRecentEvents([])).toEqual([]);
  });

  it('sorts newest first, keeps rebuild with newSignals: 0, and caps at 6', () => {
    const entries: IngestChangeLogDoc[] = Array.from({ length: 8 }, (_, i) =>
      makeEntry({
        id: `e-${i}`,
        at: `2026-12-1${i}T10:00:00.000Z`,
        kind: i === 6 ? 'rebuild' : 'batch',
        newSignals: i + 1,
        newIssueIds: i % 2 === 0 ? ['CL-01'] : [],
      }),
    );

    const events = buildRecentEvents(entries);
    expect(events).toHaveLength(6);
    expect(events[0]).toEqual({
      at: '2026-12-17T10:00:00.000Z',
      kind: 'batch',
      newSignals: 8,
      newIssues: 0,
    });
    expect(events[1]).toEqual({
      at: '2026-12-16T10:00:00.000Z',
      kind: 'rebuild',
      newSignals: 0,
      newIssues: 1,
    });
    expect(events[5].at).toBe('2026-12-12T10:00:00.000Z');
  });
});
