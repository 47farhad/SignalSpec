import { describe, expect, it } from 'vitest';
import type { IngestChangeLogDoc } from '@/types/signalspec';
import { buildActivitySeries } from '@/lib/ingest/constraints';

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
