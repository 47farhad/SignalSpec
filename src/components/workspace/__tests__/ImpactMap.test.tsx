// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createDemoDubWorkspaceSnapshot } from '@/data/demoDubWorkspace';
import { deduplicateSignals, rankClusters } from '@/lib/engine';
import { ImpactMap } from '../ImpactMap';

afterEach(() => cleanup());

function demoProps(overrides: { selectedClusterId?: string | null; verifyFirst?: boolean } = {}) {
  const run = createDemoDubWorkspaceSnapshot().latestRun!;
  const clusters = run.clusters.map((c, i) =>
    overrides.verifyFirst && i === 0 && c.provisionalEffort
      ? { ...c, verifiedEffort: { ...c.provisionalEffort, stage: 'verified' as const } }
      : c,
  );
  const rankedClusters = rankClusters(clusters, deduplicateSignals(run.signalUnits).signals, 'balanced');
  const clustersById = new Map(clusters.map((c) => [c.id, c]));
  return {
    rankedClusters,
    clustersById,
    selectedClusterId: overrides.selectedClusterId ?? null,
    onSelectCluster: vi.fn(),
  };
}

describe('ImpactMap', () => {
  it('renders quadrants, axis captions, legend, and one focusable dot per issue', () => {
    const props = demoProps();
    render(<ImpactMap {...props} />);

    expect(screen.getByRole('group', { name: 'Impact vs effort map' })).toBeInTheDocument();
    expect(screen.getByText('Quick wins')).toBeInTheDocument();
    expect(screen.getByText('Big bets')).toBeInTheDocument();
    expect(screen.getByText('Fill-ins')).toBeInTheDocument();
    expect(screen.getByText('Not worth it yet')).toBeInTheDocument();
    expect(screen.getByText('Smaller fix → Larger fix')).toBeInTheDocument();
    expect(screen.getByText('More customer pain ↑')).toBeInTheDocument();
    expect(screen.getByText('checked against code')).toBeInTheDocument();
    expect(screen.getByText('estimated')).toBeInTheDocument();
    expect(screen.getAllByRole('button')).toHaveLength(props.rankedClusters.length);
  });

  it('distinguishes verified solid dots from estimated hollow rings', () => {
    const props = demoProps({ verifyFirst: true });
    render(<ImpactMap {...props} />);

    const verifiedDot = screen.getByRole('button', { name: new RegExp(props.clustersById.get('CL-01')!.title) });
    const estimatedDot = screen.getByRole('button', { name: new RegExp(props.clustersById.get('CL-02')!.title) });
    expect(verifiedDot).toHaveAttribute('data-verified', 'true');
    expect(estimatedDot).toHaveAttribute('data-verified', 'false');
    expect(verifiedDot.querySelector('circle.dot-ring')).toHaveAttribute('fill', 'currentColor');
    expect(estimatedDot.querySelector('circle.dot-ring')).toHaveAttribute('fill', '#FFFFFF');
  });

  it('selects an issue on click and Enter, and shows a tooltip on hover or focus', () => {
    const props = demoProps();
    render(<ImpactMap {...props} />);

    const top = props.rankedClusters[0]!;
    const dot = screen.getByRole('button', { name: new RegExp(`^#${top.rank} `) });
    fireEvent.mouseEnter(dot);
    expect(screen.getByRole('tooltip')).toHaveTextContent(props.clustersById.get(top.clusterId)!.title);

    fireEvent.click(dot);
    expect(props.onSelectCluster).toHaveBeenCalledWith(top.clusterId);

    fireEvent.keyDown(dot, { key: 'Enter' });
    expect(props.onSelectCluster).toHaveBeenCalledTimes(2);

    fireEvent.mouseLeave(dot);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    fireEvent.focus(dot);
    expect(screen.getByRole('tooltip')).toBeInTheDocument();
  });

  it('nudges overlapping dots apart deterministically', () => {
    const props = demoProps();
    const identical = props.rankedClusters.slice(0, 2).map((score, i) => ({
      ...score,
      rank: i + 1,
      weightedImpactSum: 10,
      effort: { ...score.effort, score: 2.0 },
    }));
    const { container } = render(<ImpactMap {...props} rankedClusters={identical} />);
    const groups = Array.from(container.querySelectorAll('g[data-cluster-id]'));
    expect(groups).toHaveLength(2);
    expect(groups[0]!.getAttribute('style')).not.toBe(groups[1]!.getAttribute('style'));
  });
});
