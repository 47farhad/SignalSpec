'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { DEMO_WORKSPACE_ID } from '@/lib/constants';
import { Button, buttonClasses } from '@/components/ui';

const RING = ['ring-2', 'ring-info-line', 'ring-offset-4', 'ring-offset-canvas'];
const STEPS = 3;

export interface DemoTourProps {
  /** Top-ranked issue: the tour opens it and picks its recommended approach. */
  topClusterId: string;
  issueCount: number;
  quoteCount: number;
  /** Picks the recommended approach (Option A) on the top issue. */
  onSelectRecommended: () => void;
  onClose: () => void;
}

/** 3-step coach marks for the demo project: Issue → Approach → Ship. */
export function DemoTour({ topClusterId, issueCount, quoteCount, onSelectRecommended, onClose }: DemoTourProps) {
  const router = useRouter();
  const { issueId } = useParams<{ issueId?: string }>();
  const [step, setStep] = useState(1);

  const anchors = [`[data-cluster-id="${topClusterId}"]`, '#chapter-approach', '#chapter-ship'];
  const selector = anchors[step - 1];

  // Highlight the step's anchor; re-runs when the route changes because the anchor may only exist on the active step.
  useEffect(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return;
    el.classList.add(...RING);
    return () => el.classList.remove(...RING);
  }, [selector, issueId, step]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    }
    // Capture, so Esc closes the tour before the shell's "back to the list" handler sees it.
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  const copy = [
    {
      title: 'The loudest problem, ranked',
      body: `${quoteCount} messages from real customers became ${issueCount} issues. This one hurts the most customers, and every quote links back to who said it.`,
    },
    {
      title: 'Pick an approach',
      body: 'Each option names the real files it touches, checked against the dubinc/dub repo. Next picks the recommended one.',
    },
    {
      title: 'Ship it',
      body: 'Copy the spec for your coding agent. Pro opens a GitHub issue or the Claude Code command in one click.',
    },
  ][step - 1];

  function next() {
    const base = `/projects/${DEMO_WORKSPACE_ID}/issues/${encodeURIComponent(topClusterId)}?entry=demo`;
    if (step === 1) router.push(`${base}&step=approach`);
    if (step === 2) {
      onSelectRecommended();
      router.push(`${base}&step=ship`);
    }
    setStep(step + 1);
  }

  return (
    <div
      role="region"
      aria-label="Demo tour"
      className="fixed bottom-5 right-5 z-40 w-[calc(100vw-2.5rem)] animate-toast-in rounded-paper bg-surface p-4 shadow-overlay sm:w-[340px]"
    >
      <div className="flex items-center justify-between gap-3">
        <span className="font-mono text-meta tabular-nums text-fg-subtle">
          {step} of {STEPS}
        </span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Skip tour
        </Button>
      </div>
      <p className="mt-2 text-lead font-semibold text-fg">{copy.title}</p>
      <p className="mt-1 text-body text-fg-muted">{copy.body}</p>
      <div className="mt-4 flex items-center justify-end gap-2">
        {step < STEPS ? (
          <Button size="sm" variant="primary" onClick={next}>
            Next
          </Button>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={onClose}>
              Done
            </Button>
            <Link href="/#try" className={buttonClasses('primary', 'sm')}>
              Try it with my feedback
            </Link>
          </>
        )}
      </div>
    </div>
  );
}
