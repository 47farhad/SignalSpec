import { Suspense, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, EyeOff, KeyRound, Lock } from 'lucide-react';
import { HeroActions } from '@/components/landing/HeroActions';
import { HeroVisual } from '@/components/landing/HeroVisual';
import { LandingHeader, SignalSpecMark } from '@/components/landing/LandingHeader';
import { LensDemo } from '@/components/landing/LensDemo';
import { buttonClasses, cn } from '@/components/ui';

const DEMO_HREF = '/projects/demo-dub?entry=demo';
const h2 = 'text-balance font-display text-[34px] font-medium leading-[1.06] tracking-[-0.02em] text-fg sm:text-[46px]';

const TOOLS = ['GitHub', 'Claude Code', 'Cursor', 'Anthropic', 'OpenAI', 'Gemini'] as const;

const STEPS = [
  {
    title: 'Connect your repos',
    body: 'Sign in with GitHub and pick the repos behind your product. SignalSpec gets read-only access and learns how your code fits together.',
  },
  {
    title: 'Drop in feedback',
    body: 'Support chats, call notes, emails, reviews. Paste whatever you have and SignalSpec groups the duplicates, keeping every quote tied to who said it.',
  },
  {
    title: 'Ship the fix',
    body: 'Pick an approach, answer a couple of quick questions, and send a ready-to-build spec to Claude Code, Cursor, or a GitHub issue.',
  },
] as const;

const PROMISES = [
  { icon: Lock, title: 'Read-only access', body: 'SignalSpec can read the repos you choose. It can’t push, merge, or change a thing.' },
  {
    icon: KeyRound,
    title: 'Your AI key, your browser',
    body: 'Bring your own Anthropic, OpenAI, or Gemini key. It stays in your browser tab unless you choose to save it to your account.',
  },
  { icon: EyeOff, title: 'Private code is never kept', body: 'Source from private repos is read when it’s needed and never stored or logged.' },
] as const;

function Benefit({ title, body, children, flip }: { title: string; body: string; children: ReactNode; flip?: boolean }) {
  return (
    <div className="grid items-center gap-8 lg:grid-cols-2 lg:gap-16">
      <div className={cn('max-w-md', flip && 'lg:order-2')}>
        <h3 className="text-balance font-display text-[26px] font-medium leading-tight tracking-[-0.015em] text-fg sm:text-[30px]">
          {title}
        </h3>
        <p className="mt-4 text-[16px] leading-7 text-fg-muted">{body}</p>
      </div>
      <div className={cn('rounded-[20px] bg-surface-sunken p-4 sm:p-8', flip && 'lg:order-1')}>{children}</div>
    </div>
  );
}

function ClusterVignette() {
  const quotes = [
    'I export to a spreadsheet just to see countries.',
    'Can we break analytics down by region?',
    'Country filter please!!',
  ];
  return (
    <div className="rounded-paper bg-surface p-5 shadow-raised">
      <ul className="flex flex-col gap-2">
        {quotes.map((q, i) => (
          <li key={q} className={cn('quote rounded-md border border-line px-3 py-2 text-[14px]', i === 1 && 'ml-4', i === 2 && 'ml-8')}>
            “{q}”
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-[13px] font-medium text-fg">Filter analytics by country</p>
        <p className="rounded-full bg-info-bg px-2.5 py-0.5 text-meta text-info">
          <span className="font-mono tabular-nums">14</span> customers
        </p>
      </div>
    </div>
  );
}

function OptionsVignette() {
  const options = [
    { name: 'Extend the existing date filter', effort: 'Small', files: 3, pick: true },
    { name: 'Build a new analytics service', effort: 'Large', files: 7, pick: false },
  ];
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {options.map((o) => (
        <div key={o.name} className={cn('rounded-paper bg-surface p-4', o.pick ? 'shadow-overlay ring-1 ring-info-line' : 'shadow-paper')}>
          <p className={cn('text-meta', o.pick ? 'text-info' : 'text-fg-subtle')}>{o.pick ? 'Recommended' : 'Alternative'}</p>
          <p className="mt-1 text-[13px] font-medium leading-5 text-fg">{o.name}</p>
          <dl className="mt-4 grid grid-cols-2 gap-2 text-meta">
            <div>
              <dt className="text-fg-subtle">Effort</dt>
              <dd className="text-fg">{o.effort}</dd>
            </div>
            <div>
              <dt className="text-fg-subtle">Files touched</dt>
              <dd className="font-mono tabular-nums text-fg">{o.files}</dd>
            </div>
          </dl>
          {o.pick && (
            <p className="mt-4 flex items-center gap-1.5 text-meta text-success">
              <Check className="size-3.5" aria-hidden="true" />
              All file paths checked against your repo
            </p>
          )}
        </div>
      ))}
    </div>
  );
}

export default function HomePage() {
  return (
    <>
      <LandingHeader />
      <main>
        <section aria-labelledby="hero-title" className="mx-auto max-w-6xl px-5 pt-16 sm:pt-24">
          <h1
            id="hero-title"
            className="max-w-4xl text-balance font-display text-[44px] font-medium leading-[1.02] tracking-[-0.025em] text-fg sm:text-[64px] lg:text-[76px]"
          >
            Build what your customers keep asking for.
          </h1>
          <p className="mt-6 max-w-xl text-pretty text-[17px] leading-7 text-fg-muted">
            SignalSpec reads your customer feedback alongside your code, tells you which problem to solve next, and writes the
            spec your coding agent needs to ship it.
          </p>
          <div className="mt-9">
            <Suspense>
              <HeroActions />
            </Suspense>
          </div>
          <div className="mt-14 sm:mt-16">
            <HeroVisual />
          </div>
          <div className="mt-10 flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-10">
            <p className="shrink-0 text-[13px] text-fg-subtle">Works with the tools you already use</p>
            <ul className="flex flex-wrap gap-x-8 gap-y-2">
              {TOOLS.map((tool) => (
                <li key={tool} className="text-[15px] font-semibold tracking-tight text-fg-faint">
                  {tool}
                </li>
              ))}
            </ul>
          </div>
        </section>

        <section id="how" aria-labelledby="how-title" className="mx-auto mt-32 max-w-6xl scroll-mt-20 px-5 sm:mt-40">
          <h2 id="how-title" className={cn(h2, 'max-w-2xl')}>
            From a pile of feedback to a pull request in an afternoon.
          </h2>
          <ol className="mt-12 grid gap-10 sm:grid-cols-3 sm:gap-8">
            {STEPS.map((step, i) => (
              <li key={step.title} className="border-t border-line-strong pt-5">
                <span className="font-mono text-meta tabular-nums text-fg-subtle">{i + 1}</span>
                <h3 className="mt-3 text-[17px] font-semibold tracking-tight text-fg">{step.title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-fg-muted">{step.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="why" aria-label="Why SignalSpec" className="mx-auto mt-32 flex max-w-6xl scroll-mt-20 flex-col gap-24 px-5 sm:mt-40 sm:gap-32">
          <Benefit
            title="Hear the pattern, not the noise."
            body="Fourteen people describing the same problem fourteen different ways becomes one issue with fourteen voices behind it. Every quote links back to exactly where it came from."
          >
            <ClusterVignette />
          </Benefit>
          <Benefit
            flip
            title="Know what to build next, and why."
            body="Tell SignalSpec what matters this quarter and the list re-ranks on the spot. Every score shows its working, so the call is easy to explain to your team. Try it."
          >
            <LensDemo />
          </Benefit>
          <Benefit
            title="Specs that already know your code."
            body="Each approach names the real files it will touch and checks they exist, so your agent builds on what’s there instead of inventing new folders. Trade-offs sit side by side before anyone writes a line."
          >
            <OptionsVignette />
          </Benefit>
        </section>

        <section id="privacy" aria-labelledby="privacy-title" className="mx-auto mt-32 max-w-6xl scroll-mt-20 px-5 sm:mt-40">
          <h2 id="privacy-title" className={h2}>
            Your code stays yours.
          </h2>
          <ul className="mt-12 grid gap-10 sm:grid-cols-3 sm:gap-8">
            {PROMISES.map(({ icon: Icon, title, body }) => (
              <li key={title}>
                <Icon className="size-5 text-fg" aria-hidden="true" />
                <h3 className="mt-4 text-[17px] font-semibold tracking-tight text-fg">{title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-fg-muted">{body}</p>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="cta-title" className="mx-auto mt-32 max-w-6xl px-5 pb-24 sm:mt-40">
          <div className="rounded-[24px] bg-fg px-6 py-14 sm:px-14 sm:py-20">
            <h2
              id="cta-title"
              className="max-w-2xl text-balance font-display text-[34px] font-medium leading-[1.06] tracking-[-0.02em] text-white sm:text-[52px]"
            >
              Stop guessing what to build next.
            </h2>
            <p className="mt-5 max-w-lg text-[16px] leading-7 text-white/70">
              Walk through a real open-source codebase with real feedback already loaded. No sign-up, no API key.
            </p>
            <Link href={DEMO_HREF} className={cn(buttonClasses('secondary', 'lg'), 'mt-8 focus-visible:ring-offset-fg')}>
              Explore the demo project
              <ArrowRight className="size-4" aria-hidden="true" />
            </Link>
          </div>
        </section>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-8 text-[13px] text-fg-subtle sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2 text-fg">
            <SignalSpecMark />
            <span className="font-semibold tracking-tight">SignalSpec</span>
          </span>
          <span>For small teams building with AI coding agents.</span>
        </div>
      </footer>
    </>
  );
}
