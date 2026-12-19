// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { PriorityScore } from '@/components/ui/PriorityScore';

describe('PriorityScore', () => {
  afterEach(() => cleanup());

  it('renders inline priority label with two-decimal score and default tooltip', () => {
    render(<PriorityScore value={2.5} />);
    expect(screen.getByText('priority')).toBeInTheDocument();
    expect(screen.getByText('2.50')).toBeInTheDocument();
    expect(
      screen.getByTitle(
        'Priority score: weighted customer demand ÷ estimated effort. Higher means fix sooner.',
      ),
    ).toBeInTheDocument();
  });

  it('includes lensLabel in the tooltip when provided', () => {
    render(<PriorityScore value={1.234} lensLabel="Quick Wins" />);
    expect(screen.getByText('1.23')).toBeInTheDocument();
    expect(
      screen.getByTitle(
        'Priority score (Quick Wins focus): weighted customer demand ÷ estimated effort. Higher means fix sooner.',
      ),
    ).toBeInTheDocument();
  });

  it('renders stacked lg variant with big number above priority caption', () => {
    const { container } = render(<PriorityScore value={3.1} size="lg" />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.className).toContain('flex-col');
    expect(wrapper.children[0]).toHaveTextContent('3.10');
    expect(wrapper.children[1]).toHaveTextContent('priority');
  });
});
