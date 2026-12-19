// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ProjectActivityDay } from '@/types/signalspec';
import { ActivityChart } from '@/components/dashboard/ActivityChart';

function makeDays(overrides: Record<number, Partial<ProjectActivityDay>> = {}): ProjectActivityDay[] {
  const start = Date.UTC(2026, 11, 6);
  return Array.from({ length: 14 }, (_, i) => ({
    date: new Date(start + i * 86_400_000).toISOString().slice(0, 10),
    signals: 0,
    newIssues: 0,
    ...overrides[i],
  }));
}

describe('ActivityChart', () => {
  afterEach(() => cleanup());

  it('renders empty state with Add feedback link when all 14 days are zero', () => {
    render(<ActivityChart days={makeDays()} emptyActionHref="/projects/p1" />);
    expect(screen.getByText('No new feedback processed in the last 14 days.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add feedback' })).toHaveAttribute('href', '/projects/p1');
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('renders focusable bars, tooltip on focus/hover, arrow navigation, and sr-only table', () => {
    const days = makeDays({
      0: { signals: 2, newIssues: 0 },
      8: { signals: 12, newIssues: 1 },
      13: { signals: 5, newIssues: 2 },
    });
    render(<ActivityChart days={days} />);

    const bars = screen.getAllByRole('img');
    expect(bars).toHaveLength(14);
    expect(bars[8]).toHaveAttribute('aria-label', expect.stringContaining('12 signals, 1 new issue'));
    expect(bars[13]).toHaveAttribute('aria-label', expect.stringContaining('5 signals, 2 new issues'));

    // Focus shows tooltip and ArrowRight / ArrowLeft move focus between bars
    fireEvent.focus(bars[8]);
    const tooltip = screen.getByRole('tooltip');
    expect(tooltip.textContent).toContain('12 signals');
    expect(tooltip.textContent).toContain('1 new issue');

    fireEvent.keyDown(bars[8], { key: 'ArrowRight' });
    expect(document.activeElement).toBe(bars[9]);

    fireEvent.keyDown(bars[9], { key: 'ArrowLeft' });
    expect(document.activeElement).toBe(bars[8]);

    // Screen-reader table contains the same data
    const table = screen.getByRole('table');
    expect(table).toHaveClass('sr-only');
    expect(table.querySelectorAll('tbody tr')).toHaveLength(14);

    // Legend
    expect(screen.getByText('signals')).toBeInTheDocument();
    expect(screen.getByText('new issue')).toBeInTheDocument();
  });
});
