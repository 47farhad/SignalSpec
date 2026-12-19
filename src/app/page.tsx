import { Suspense, type CSSProperties, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowRight, Check, EyeOff, KeyRound, Lock } from 'lucide-react';
import { AuthErrorNotice } from '@/components/landing/AuthErrorNotice';
import { HeroVisual } from '@/components/landing/HeroVisual';
import { LandingHeader, SignalSpecMark } from '@/components/landing/LandingHeader';
import { LensDemo } from '@/components/landing/LensDemo';
import { CountUp, InView } from '@/components/landing/Motion';
import { PricingSection } from '@/components/landing/PricingSection';
import { TryBox } from '@/components/landing/TryBox';
import { buttonClasses, cn } from '@/components/ui';

const DEMO_HREF = '/projects/demo-dub?entry=demo';
const h2 = 'text-balance font-display text-[34px] font-medium leading-[1.06] tracking-[-0.02em] text-fg sm:text-[46px]';

/** Scroll reveal inside an `<InView>`: rises and sharpens once the section is on screen. */
const reveal =
  'opacity-0 translate-y-5 blur-[6px] transition-[opacity,transform,filter] duration-[900ms] ease-snappy group-data-[inview=true]/iv:translate-y-0 group-data-[inview=true]/iv:opacity-100 group-data-[inview=true]/iv:blur-0';
const wait = (ms: number): CSSProperties => ({ transitionDelay: `${ms}ms` });

/** Splits a headline into words that arrive one after another (on load, or on scroll with `inView`). */
function Words({ text, inView, start = 0 }: { text: string; inView?: boolean; start?: number }) {
  return text.split(' ').map((word, i) => (
    <span key={i}>
      <span
        style={inView ? wait(start + i * 70) : { animationDelay: `${start + i * 70}ms` }}
        className={cn('inline-block', inView ? reveal : 'animate-word')}
      >
        {word}
      </span>{' '}
    </span>
  ));
}

const TOOLS = ['GitHub', 'Claude Code', 'Cursor', 'Anthropic', 'OpenAI', 'Gemini'] as const;

const STEPS = [
  {
    title: 'Feedback',
    body: 'Ingested automatically from support chats, reviews, call notes, and emails—or paste a batch to try it right away.',
  },
  {
    title: 'See what to build',
    body: 'Problems ranked by how many customers they cost you, each with verbatim quotes and the files it touches.',
  },
  { title: 'Ship the fix', body: 'Get a ready-to-build spec for Claude Code, Cursor or a GitHub issue.' },
] as const;

const PROMISES = [
  { icon: Lock, title: 'Read-only access', body: 'SignalSpec can read the repos you choose. It can’t push, merge, or change a thing.' },
  {
    icon: KeyRound,
    title: 'Bring your own key, free forever',
    body: 'Prefer your own Anthropic, OpenAI or Gemini key? It’s free on every plan, never uses credits, and stays in your browser tab unless you save it.',
  },
  { icon: EyeOff, title: 'Private code is never kept', body: 'Source from private repos is read when it’s needed and never stored or logged.' },
] as const;

function Benefit({ title, body, children, flip }: { title: string; body: string; children: ReactNode; flip?: boolean }) {
  return (
    <InView className="grid items-center gap-8 lg:grid-cols-2 lg:gap-16">
      <div className={cn('max-w-md', reveal, flip && 'lg:order-2')}>
        <h3 className="text-balance font-display text-[26px] font-medium leading-tight tracking-[-0.015em] text-fg sm:text-[30px]">{title}</h3>
        <p className="mt-4 text-[16px] leading-7 text-fg-muted">{body}</p>
      </div>
      <div style={wait(150)} className={cn('rounded-[20px] bg-surface-sunken p-4 sm:p-8', reveal, flip && 'lg:order-1')}>
        {children}
      </div>
    </InView>
  );
}

function ClusterVignette() {
  const quotes = [
    { text: 'I export to a spreadsheet just to see countries.', from: '-translate-x-10 -rotate-3', at: '' },
    { text: 'Can we break analytics down by region?', from: 'translate-x-12 rotate-2', at: 'ml-4' },
    { text: 'Country filter please!!', from: '-translate-x-6 rotate-[4deg]', at: 'ml-8' },
  ];
  const settle =
    'opacity-0 transition-[opacity,transform] duration-[900ms] ease-snappy group-data-[inview=true]/iv:translate-x-0 group-data-[inview=true]/iv:rotate-0 group-data-[inview=true]/iv:opacity-100';
  return (
    <div className="rounded-paper bg-surface p-5 shadow-raised">
      <ul className="flex flex-col gap-2">
        {quotes.map((q, i) => (
          <li key={q.text} style={wait(300 + i * 140)} className={cn('quote rounded-md border border-line px-3 py-2 text-[14px]', q.at, q.from, settle)}>
            “{q.text}”
          </li>
        ))}
      </ul>
      <div className="mt-4 flex items-center justify-between gap-3 border-t border-line pt-4">
        <p className="text-[13px] font-medium text-fg">Filter analytics by country</p>
        <p
          style={wait(800)}
          className="scale-90 rounded-full bg-info-bg px-2.5 py-0.5 text-meta text-info opacity-0 transition-[opacity,transform] duration-500 ease-snappy group-data-[inview=true]/iv:scale-100 group-data-[inview=true]/iv:opacity-100"
        >
          <span className="font-mono tabular-nums">
            <CountUp to={14} delay={900} duration={900} />
          </span>{' '}
          customers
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
        <div
          key={o.name}
          style={wait(600)}
          className={cn(
            'rounded-paper bg-surface p-4 shadow-paper transition-[transform,box-shadow,opacity] duration-700 ease-snappy',
            o.pick
              ? 'ring-1 ring-transparent group-data-[inview=true]/iv:-translate-y-2 group-data-[inview=true]/iv:shadow-overlay group-data-[inview=true]/iv:ring-info-line'
              : 'group-data-[inview=true]/iv:opacity-60',
          )}
        >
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
            <p
              style={wait(1100)}
              className="mt-4 flex items-center gap-1.5 text-meta text-success opacity-0 transition-opacity duration-500 group-data-[inview=true]/iv:opacity-100"
            >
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
    <div className="landing">
      <LandingHeader />
      <main>
        <section aria-labelledby="hero-title" className="mx-auto max-w-6xl px-5 pt-14 sm:pt-20">
          <h1
            id="hero-title"
            className="max-w-4xl text-balance font-display text-[44px] font-medium leading-[1.02] tracking-[-0.025em] text-fg sm:text-[64px] lg:text-[76px]"
          >
            <Words text="See what your customers need built next." />
          </h1>
          <p style={{ animationDelay: '450ms' }} className="mt-6 max-w-2xl animate-rise text-pretty text-[17px] leading-7 text-fg-muted">
            Paste your customer feedback. SignalSpec ranks the problems by how many customers they cost you, backs each one with
            real quotes, maps it to the files in your repo, and writes the spec your coding agent needs. Free to try, no sign-up.
          </p>
          <div style={{ animationDelay: '600ms' }} className="mt-9 animate-rise">
            <Suspense>
              <AuthErrorNotice />
            </Suspense>
            <TryBox />
          </div>
          <div className="mt-10 sm:mt-12">
            <HeroVisual />
          </div>
          <div className="mt-10 flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-10">
            <p className="shrink-0 text-[13px] text-fg-subtle">Works with the tools you already use</p>
            <div className="min-w-0 flex-1 overflow-hidden [mask-image:linear-gradient(to_right,transparent,black_12%,black_88%,transparent)]">
              <ul className="flex w-max animate-marquee hover:[animation-play-state:paused]">
                {[...TOOLS, ...TOOLS].map((tool, i) => (
                  <li key={i} aria-hidden={i >= TOOLS.length} className="pr-12 text-[16px] font-semibold tracking-tight text-fg-faint">
                    {tool}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <section id="how" aria-labelledby="how-title" className="mx-auto mt-32 max-w-6xl scroll-mt-20 px-5 sm:mt-40">
          <InView>
            <h2 id="how-title" className={cn(h2, 'max-w-3xl')}>
              <Words inView text="From a pile of feedback to a pull request in an afternoon." />
            </h2>
            <ol className="mt-14 grid gap-10 sm:grid-cols-3 sm:gap-8">
              {STEPS.map((step, i) => (
                <li key={step.title} className="relative pt-5">
                  <span
                    aria-hidden="true"
                    style={wait(500 + i * 250)}
                    className="absolute inset-x-0 top-0 h-px origin-left scale-x-0 bg-fg/25 transition-transform duration-[1200ms] ease-snappy group-data-[inview=true]/iv:scale-x-100"
                  />
                  <div style={wait(700 + i * 250)} className={reveal}>
                    <span className="font-mono text-meta tabular-nums text-fg-subtle">{i + 1}</span>
                    <h3 className="mt-3 text-[17px] font-semibold tracking-tight text-fg">{step.title}</h3>
                    <p className="mt-2 text-[15px] leading-6 text-fg-muted">{step.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </InView>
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

        <section id="pricing" aria-labelledby="pricing-title" className="mx-auto mt-32 max-w-6xl scroll-mt-20 px-5 sm:mt-40">
          <InView>
            <h2 id="pricing-title" className={cn(h2, 'max-w-3xl')}>
              <Words inView text="Simple pricing. Your own key is always free." />
            </h2>
            <div style={wait(400)} className={cn('mt-12', reveal)}>
              <PricingSection />
            </div>
          </InView>
        </section>

        <section id="privacy" aria-labelledby="privacy-title" className="mx-auto mt-32 max-w-6xl scroll-mt-20 px-5 sm:mt-40">
          <InView>
          <h2 id="privacy-title" className={h2}>
            <Words inView text="Your code stays yours." />
          </h2>
          <ul className="mt-12 grid gap-10 sm:grid-cols-3 sm:gap-8">
            {PROMISES.map(({ icon: Icon, title, body }, i) => (
              <li key={title} style={wait(400 + i * 150)} className={reveal}>
                <Icon className="size-5 text-fg" aria-hidden="true" />
                <h3 className="mt-4 text-[17px] font-semibold tracking-tight text-fg">{title}</h3>
                <p className="mt-2 text-[15px] leading-6 text-fg-muted">{body}</p>
              </li>
            ))}
          </ul>
          </InView>
        </section>

        <section aria-labelledby="cta-title" className="mx-auto mt-32 max-w-6xl px-5 pb-24 sm:mt-40">
          <InView className="relative isolate overflow-hidden rounded-[24px] bg-fg px-6 py-16 sm:px-14 sm:py-24">
            <div aria-hidden="true" className="absolute -right-32 -top-40 -z-10 size-[520px] animate-drift rounded-full bg-info-solid/35 blur-[90px]" />
            <div
              aria-hidden="true"
              style={{ animationDelay: '-8s' }}
              className="absolute -bottom-48 left-1/4 -z-10 size-[420px] animate-drift rounded-full bg-success-solid/20 blur-[90px]"
            />
            <h2
              id="cta-title"
              className="max-w-2xl text-balance font-display text-[34px] font-medium leading-[1.06] tracking-[-0.02em] text-white sm:text-[52px]"
            >
              <Words inView text="Stop guessing what to build next." />
            </h2>
            <p style={wait(500)} className={cn('mt-6 max-w-lg text-[16px] leading-7 text-white/70', reveal)}>
              Walk through a real open-source codebase with real feedback already loaded. No sign-up, no API key.
            </p>
            <div style={wait(650)} className={cn('mt-9', reveal)}>
              <Link href={DEMO_HREF} className={cn(buttonClasses('secondary', 'lg'), 'group focus-visible:ring-offset-fg')}>
                Explore the demo project
                <ArrowRight className="size-4 transition-transform duration-300 ease-snappy group-hover:translate-x-1" aria-hidden="true" />
              </Link>
            </div>
          </InView>
        </section>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-3 px-5 py-8 text-[13px] text-fg-subtle sm:flex-row sm:items-center sm:justify-between">
          <span className="flex items-center gap-2 text-fg">
            <SignalSpecMark />
            <span className="font-semibold tracking-tight">SignalSpec</span>
          </span>
          <span>For teams building with AI coding agents.</span>
        </div>
      </footer>
    </div>
  );
}
