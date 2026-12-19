# Home dashboard v2: a dashboard with something to say

_Design spec · 2026-12-19 · Supersedes the layout in [`DASHBOARD_ACTIVITY_AND_RAIL_UI.md`](DASHBOARD_ACTIVITY_AND_RAIL_UI.md) §3.2 (its components `PriorityScore`, `Sparkline`, `ActivityChart` and `buildActivitySeries` are reused). The Paper & Ink rules still apply: semantic color only, mono + `tabular-nums` for ids, scores and counts, and whitespace before lines._

## 1. Problems

1. **The dashboard is a list of counts.** "2 issues · 2 signals · 2 accounts" per card and a flat sparkline don't answer the questions a PM opens it for: *what are customers telling us, what should we fix first, and what changed?*
2. **The greeting is weak.** At 19px in Newsreader serif it reads like a caption. The user dislikes the serif here.
3. **Cards stretch together.** Opening "Details" on one card stretches its grid neighbour to the same height (the CSS grid's `align-items: stretch`), leaving a tall empty card.
4. **Details pops open** with no motion.

## 2. Direction

**"Morning briefing."** The page reads top to bottom like a short report:

1. A **headline**: who you are and what happened, in one confident sentence.
2. **Pulse**: four numbers with direction (↑/↓ vs the previous week).
3. **What to fix**: one ranked list of the top issues across *all* projects. This is the most valuable thing on the page, so it gets the most space.
4. **Why**: what customers are saying (the signal-type mix and enterprise share) next to the activity over time.
5. **What changed**: a short activity feed.
6. **Your projects**: richer, independent cards.

Wider canvas: `max-w-[1120px]` (up from 880). It uses a 12-column grid on `lg`, and everything stacks to one column below `lg`.

### 2.1 Typography (applies to this page)

- Add **Bricolage Grotesque** via `next/font/google` in `src/app/layout.tsx` (`variable: '--font-heading'`, `axes: ['opsz']`, `display: 'swap'`) and add a Tailwind family `heading: ['var(--font-heading)', 'ui-sans-serif', 'system-ui', 'sans-serif']`. Keep Newsreader as `font-display` for the rest of the app (landing etc.): this pass changes the dashboard only.
- **Greeting:** `font-heading text-[40px] sm:text-[44px] font-semibold leading-[1.05] tracking-[-0.03em] text-fg`.
- **Section titles** (every dashboard `h2`): `font-heading text-[17px] font-semibold tracking-[-0.01em] text-fg`, with an optional muted suffix in `text-meta font-normal text-fg-subtle` (e.g. "Activity · last 14 days"). They replace today's tiny grey `text-meta` headings so the page has a clear rhythm.
- **Pulse numbers:** `font-heading text-[32px] font-semibold tabular-nums tracking-[-0.02em]`. Bricolage has tabular figures, and the numbers should feel like headline figures.
- **Mono stays for** ids (`CL-01`), priority values, and small counts in rows.
- Body text stays Inter.

### 2.2 Signal-type color key (one key for the whole page)

| Type | Label | Swatch / bar color |
| --- | --- | --- |
| `churn_risk` | Churn risk | `bg-danger-solid` |
| `blocker` | Blocker | `bg-warning-solid` |
| `workflow_friction` | Workflow friction | `bg-info-solid` |
| `feature_request` | Feature request | `bg-fg-faint` |

Define it once as `SIGNAL_TYPE_META` in `src/components/dashboard/signalTypes.ts` (label + bar class + a text class for small badges) and use it everywhere on the page: the mix bar, the issue badges and the card mini-bars.

---

## 3. Data additions (deliberate contract change, `src/types/signalspec.ts`)

```ts
export interface ProjectOverviewIssue {
  // ...existing
  /** Most common signal type among the issue's active signals (ties: churn_risk > blocker > workflow_friction > feature_request). */
  dominantType: SignalType | null;
}

export interface ProjectSignalMix {
  churn_risk: number;
  blocker: number;
  workflow_friction: number;
  feature_request: number;
  /** Active signals from enterprise-segment accounts. */
  enterprise: number;
}

export interface ProjectActivityEvent {
  at: string;            // ISO
  kind: "batch" | "rebuild";
  newSignals: number;
  newIssues: number;
}

export interface ProjectOverview {
  // ...existing (activity stays)
  /** Counts over active (verified, non-excluded, deduped) signals. */
  signalMix: ProjectSignalMix;
  /** Up to 6 most recent change-log entries, newest first. */
  recentEvents: ProjectActivityEvent[];
}
```

- All three are computed in `getProjectOverview` from data it **already loads**: the effective signals, the clusters, and the change log it now reads for `activity`. No new reads and no new routes.
- Put the pure helpers (`buildSignalMix`, `dominantSignalType`, `buildRecentEvents`) next to `buildActivitySeries` in `src/lib/ingest/constraints.ts`, with unit tests (empty, ties, excluded/unverified signals ignored, rebuild events kept with `newSignals: 0`, ordering and the cap of 6).
- Demo workspaces: zero mix, `[]` events, and `dominantType` computed normally.

---

## 4. Layout

```
┌───────────────────────────────────────────────────────────────────────────┐
│ Good afternoon, ada                                                        │  heading 44px
│ 6 new signals created 2 new issues since your last visit.                  │  lead, fg-muted
│ Highest priority right now: Audio Capture Resilience in clutch-ai.         │
│                                                           [+ New project]  │
├──────────────┬──────────────┬──────────────┬──────────────────────────────┤
│ 6            │ 2            │ 0            │ 6                             │  Pulse
│ signals 14d  │ new issues   │ waiting      │ accounts heard from           │
│ ▁▁▁▁▁▂▇ ↑6   │ ▁▁▁▁▁▁▅ ↑2   │ all clear ✓  │ 33% enterprise                │
└──────────────┴──────────────┴──────────────┴──────────────────────────────┘

┌─ What to fix next ─────────────────────── (8 cols) ┐ ┌─ What customers say (4) ┐
│ 1  Audio Capture Resilience…   clutch-ai  ●Blocker │ │ ████████▒▒▒▒░░░░  (bar)  │
│    ████████████████████  priority 4.75 · 2 signals │ │ ● Churn risk     2  33%  │
│ 2  macOS Sonoma UI Overlay…    clutch-ai  ●Friction│ │ ● Blocker        2  33%  │
│    ███████████████       priority 3.67 · 1 signal  │ │ ● Friction       1  17%  │
│ 3  Pawn Promotion Move…  new   Chess      ●Bug…    │ │ ● Feature req.   1  17%  │
│    ██████████            priority 2.50             │ │ ─────────────            │
│ …up to 6                                            │ │ ◐ 33% from enterprise    │
└─────────────────────────────────────────────────────┘ └──────────────────────────┘

┌─ Activity · last 14 days ─────────────── (8 cols) ┐ ┌─ Recent (4 cols) ───────┐
│ (existing ActivityChart, height 180)                │ │ ● Chess                  │
│                                                      │ │   2 signals · 1 new issue│
│                                                      │ │   2 h ago                │
│                                                      │ │ ● clutch-ai              │
│                                                      │ │   4 signals · 3 issues   │
└──────────────────────────────────────────────────────┘ └──────────────────────────┘

Your projects                                        (3-col grid on lg, 2 on sm)
┌──────────────────┐ ┌──────────────────┐
│ Chess        ● │ │ clutch-ai        │
│ 2 repos · 2 h ago │ │ …                │
│ 2 issues 2 signals│ │                  │
│ ▂▂▂▂▂▂▇  +2 wk    │ │                  │
│ ███▒▒░ type mix   │ │                  │
│ Top: Pawn Promo…  │ │                  │
│ [Open] Details ⌄  │ │                  │
└──────────────────┘ └──────────────────┘
```

### 4.1 Hero

- The left column holds the greeting plus a **briefing sentence** in `text-lead text-fg-muted max-w-[60ch]`, with key numbers in `font-medium text-fg tabular-nums` and project or issue names in `text-fg`. Build it from data:
  1. If there are changes since the last visit: `{N} new signals created {M} new issues since your last visit.` (drop zero parts; use "moved up" or "grew" phrasing when only those changed). Otherwise, if there's activity in the last 7 days: `{N} signals processed this week.` Otherwise: `Quiet week, nothing new to process.`
  2. If any issues exist: `Highest priority right now: {title} in {project}.` The title is a link to the issue (`hover:underline`).
- `New project` (secondary sm button) moves to the hero's top-right (on mobile, below the sentence). Remove it from the "Your projects" header. Keep the inline create form, now shown under the hero.
- Hero padding: `pt-14 pb-2`, with a 36px gap to the Pulse.

### 4.2 Pulse (upgrade the existing tiles)

- Same 4 tiles, taller (`py-5 px-5`), numbers per §2.1.
- **Delta line** under each label, `text-meta tabular-nums`:
  - Signals and new issues: the last 7 days vs the previous 7 days from `activity`. Up: `↑ {d} vs last week` in `text-success`; down: `↓ {d}` in `text-fg-subtle` (down isn't bad); equal: `same as last week` in `text-fg-subtle`. Keep the sparkline at the right of the tile, 72×24.
  - Waiting: when 0, `all clear` with a `Check` icon in `text-success`; otherwise `{n} items in queue` in `text-warning`.
  - Accounts: `{p}% enterprise` (from `signalMix.enterprise / total mix`), or nothing when there are no signals.

### 4.3 What to fix next (lg: `col-span-8`)

- `Card p-0`, header row `px-5 pt-5 pb-3`: title "What to fix next" and the muted suffix "across all projects".
- **Rows:** the union of every project's `topIssues` and `sinceLastVisit.changedIssues`, deduped by `projectId+id`, sorted by `priorityScore` desc, capped at 6. Each row is a `Link` to the issue, `px-5 py-3`, `hover:bg-surface-hover`, separated by `divide-y divide-line`:
  - Line 1: rank number (`w-5 font-mono text-meta text-fg-faint`), title (`text-[14px] font-medium text-fg truncate`), the `new` badge or `↑ n→m` marker if changed (reuse `ChangeMarker`), then on the right the project name (`text-meta text-fg-subtle truncate max-w-[120px]`) and the type badge (a 6px swatch dot plus the label in `text-meta text-fg-muted`; omit when `dominantType` is null).
  - Line 2 (indented under the title): a **priority bar**, 6px tall, `rounded-full bg-surface-sunken` track, filled `bg-fg` (ink), width = score / max score on the list. Right of it: `<PriorityScore>` and `· {n} signals` in `text-meta text-fg-subtle`.
- The top row's bar uses `bg-info-solid` to mark "fix this first". The rest stay ink.
- Empty: "No issues yet. Add feedback to a project and SignalSpec will rank what to fix." with an `Add feedback` link to the most recent project.
- **This replaces the old "Catch up" section** (its information now lives in the hero sentence, the change markers and the Recent feed). Remove `catchUpItems`/`catchUpSentence` if they become unused.

### 4.4 What customers say (lg: `col-span-4`)

- `Card p-5`, title "What customers say".
- **Stacked bar:** a 10px tall `rounded-full overflow-hidden flex`, one segment per type in §2.2 order, width = share. A segment with 0 is omitted.
- **Legend rows** below (`mt-4 flex flex-col gap-2`): swatch (8px rounded-sm), label (`text-[13px] text-fg`), count (`font-mono text-meta text-fg-muted ml-auto`) and percent (`font-mono text-meta text-fg-subtle w-10 text-right`).
- **Enterprise line**, after a `border-t border-line pt-3 mt-4`: a small 28px SVG ring (track `stroke-line`, arc `stroke-info-solid`, 4px stroke) plus `{p}% from enterprise accounts` (`text-meta text-fg-muted`, mono percent).
- It respects the Activity project filter? **No**: keep it all-projects so the page has one filter only, on Activity. Caption: `all projects`.
- Empty (0 signals): the bar becomes a single `bg-surface-sunken` track with "No signals yet".

### 4.5 Activity (lg: `col-span-8`) and Recent (lg: `col-span-4`)

- Activity: the existing `ActivityChart` in a `Card p-5`, chart height raised to 180, with the existing project `<select>` in the card header (top-right). The section title follows §2.1.
- **Recent:** `Card p-5`, title "Recent". A vertical timeline: merge every project's `recentEvents`, sort newest first, and cap at 6. Each item has a 7px dot (`bg-info-solid` for batch, `bg-fg-faint` for rebuild) on a 1px `bg-line` vertical rule, then:
  - line 1: the project name (`text-[13px] font-medium text-fg`) linking to the project;
  - line 2: `{n} signals · {m} new issues` (drop zero parts; rebuild → `Rebuilt issues`) in `text-meta text-fg-muted` with mono numbers;
  - line 3: `timeAgo(at)` in `text-meta text-fg-subtle`.
- Empty: "Nothing processed yet."
- Make the Activity and Recent cards the same height on `lg` (`lg:items-stretch` on that row is intended here, unlike the project grid). Recent scrolls internally if needed.

### 4.6 Your projects

- Title per §2.1, with a muted suffix showing the count. Grid: `grid gap-4 sm:grid-cols-2 lg:grid-cols-3 items-start`. **`items-start` fixes the neighbour-stretch bug**: each card sizes to its own content. Verify that opening Details on one card leaves its neighbour's height unchanged.
- **Card** (`p-5 flex flex-col gap-4`):
  - Header: the name (`font-heading text-[16px] font-semibold`) with the status dot, and the meta `2 repos · Processed 2 h ago` (merge today's separate status line into the meta row).
  - Stats: unchanged three numbers, numbers in `font-heading text-[22px] font-semibold`.
  - Sparkline row: unchanged.
  - **Type mix mini-bar:** a 4px stacked bar of the project's `signalMix` (same colors), with `title` = "2 churn risk · 1 blocker …". Hidden when there are 0 signals.
  - Top issue: unchanged.
  - Actions: unchanged (`Open` primary + `Details`).
- **Details animation:**
  - Always render the details container and animate it with the grid-rows technique: wrapper `grid transition-[grid-template-rows,opacity] duration-200 ease-snappy`, `grid-rows-[0fr] opacity-0` when closed and `grid-rows-[1fr] opacity-100` when open, with an inner `overflow-hidden min-h-0`.
  - Set `inert` (and `aria-hidden`) on the inner content when closed so its links aren't tabbable.
  - Keep `aria-expanded`/`aria-controls` on the button and the chevron rotation (`transition-transform duration-200`).
  - Respect `motion-reduce:transition-none`.
- Only one card is expanded at a time (as today). The neighbour never changes height.

### 4.7 Loading and errors

- The skeleton mirrors the new layout: the hero line, 4 pulse tiles, an 8/4 row, an 8/4 row, and 3 cards, all `animate-progress-pulse rounded-paper bg-surface-hover`.
- If the overview fails: keep the per-card `Retry`, and show the Pulse, Fix and Say cards with an inline "Couldn't load stats · Retry".

---

## 5. Keep

- Every existing ARIA hook and label used by the tests unless a section explicitly removes it (Catch up). Update `HomeDashboard.test.tsx` to the new structure.
- No new dependencies besides the Google font, no `localStorage`, and no `console.*`.

## 6. Acceptance

- The page answers *what to fix, why, and what changed* without clicking anything.
- The greeting is large and uses the new heading face, and all section titles share it. Nothing else on the page uses Newsreader.
- Opening Details animates and never changes the neighbouring card.
- The full gate passes: `npm run lint && npx tsc --noEmit && npm test && npm run build`.
