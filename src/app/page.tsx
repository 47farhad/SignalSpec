import type { ReactNode } from 'react';
import { CompetitiveWedgeMatrix } from '@/components/landing/CompetitiveWedgeMatrix';
import { LandingHeader } from '@/components/landing/LandingHeader';
import { PipelineArchitecturePreview } from '@/components/landing/PipelineArchitecturePreview';
import { ThreePathOnboarding } from '@/components/landing/ThreePathOnboarding';
import { Badge } from '@/components/ui';

function Section({
  id,
  eyebrow,
  title,
  description,
  children,
}: {
  id: string;
  eyebrow: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-20">
      <div className="mb-5 flex flex-col gap-1.5">
        <span className="font-mono text-2xs uppercase tracking-wider text-fg-subtle">{eyebrow}</span>
        <h2 id={`${id}-title`} className="text-lg font-semibold tracking-tight text-fg">
          {title}
        </h2>
        {description && <p className="max-w-2xl text-[13px] leading-relaxed text-fg-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <LandingHeader />
      <main className="mx-auto flex max-w-6xl flex-col gap-20 px-5 pb-24 pt-16 sm:pt-20">
        <section aria-labelledby="hero-title" className="flex max-w-3xl flex-col gap-5">
          <Badge mono className="self-start">
            for technical founders &amp; product engineers
          </Badge>
          <h1 id="hero-title" className="text-balance text-3xl font-semibold leading-[1.1] tracking-tight text-fg sm:text-[44px]">
            Codebase-aware product decisions &amp; executable specs
          </h1>
          <p className="max-w-2xl text-pretty text-[15px] leading-relaxed text-fg-muted">
            Grounded in raw customer evidence and your actual repository. Paste this week’s complaints — get
            deterministic priorities, verified file paths, and a spec your coding agent or engineer can execute.
          </p>
          <ul className="flex flex-wrap gap-x-5 gap-y-1 font-mono text-2xs text-fg-subtle">
            <li>0 git clone</li>
            <li>BYOK · session-only keys</li>
            <li>Claude Code &amp; Cursor handoff</li>
          </ul>
        </section>

        <Section
          id="pipeline"
          eyebrow="Pipeline"
          title="From raw signal to executable spec"
          description="Five deterministic stages. Language models extract and propose; arithmetic and verification decide."
        >
          <PipelineArchitecturePreview />
        </Section>

        <Section
          id="paths"
          eyebrow="Get started"
          title="Choose an entry path"
          description="Explore the pre-indexed demo instantly, or point SignalSpec at your own repository."
        >
          <ThreePathOnboarding />
        </Section>

        <Section
          id="compare"
          eyebrow="Positioning"
          title="The missing layer between customer evidence and your coding agent"
          description="Feedback tools don’t see code. Coding agents don’t see customers. SignalSpec connects the two with verifiable evidence and repo-grounded trade-offs."
        >
          <CompetitiveWedgeMatrix />
        </Section>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-6 font-mono text-2xs text-fg-subtle">
          <span>SignalSpec v0.1</span>
          <span>Contents: read-only · no raw private code at rest</span>
        </div>
      </footer>
    </>
  );
}
