# Dashboard activity, readable priority, and the collapsed rail

_Design spec · 2026-12-19 · Follows [`DASHBOARD_AND_FOCUS_UI.md`](DASHBOARD_AND_FOCUS_UI.md). Every Paper & Ink rule still applies: semantic color only, mono + `tabular-nums` for ids, scores and counts, one primary action per view, and whitespace before lines._

## 1. Problems

1. **"P 2.50" is cryptic.** A bare `P` prefix doesn't read as "priority". A user seeing the dashboard for the first time can't decode it.
2. **The home dashboard feels empty.** It shows counts and lists, but nothing about *what has been happening over time*. Is feedback still flowing? Did last week produce new issues?
3. **The collapsed sidebar is a trap.** Once collapsed, users can't find a way to expand it again: the only toggle sits at the bottom of the rail, below every project, so it's easy to miss or ends up off-screen. The rail itself also looks odd: mono 11px initials on grey blobs, no status, no grouping.

---

## 2. Readable priority (everywhere a score is shown)

### 2.1 Component: `PriorityScore`

Add `src/components/ui/PriorityScore.tsx` and export it from `src/components/ui/index.ts`.

```tsx
<PriorityScore value={2.5} />            // inline: "priority 2.50"
<PriorityScore value={2.5} size="lg" />  // stacked: "2.50" big, "priority" caption under it
```

- **Inline (default):** `<span class="inline-flex items-baseline gap-1">` holding the word `priority` (`text-meta text-fg-subtle`, sans) followed by the number (`font-mono tabular-nums text-fg-muted`, `toFixed(2)`).
- **`lg`:** used only where a big number already sits in a stat layout.
- **Tooltip** (native `title`) on the wrapper: `Priority score: weighted customer demand ÷ estimated effort. Higher means fix sooner.`
- Accept an optional `className` and an optional `lensLabel?: string`. When `lensLabel` is given, the title becomes `Priority score (<lensLabel> lens): weighted customer demand ÷ estimated effort. Higher means fix sooner.`

### 2.2 Where it replaces the bare number

| File | Today | Change |
| --- | --- | --- |
| `dashboard/HomeDashboard.tsx` (catch-up rows, details list) | `P 2.50` | `<PriorityScore value=… />`; widen the column from `w-14` to `w-24`, right-aligned |
| `onboarding/AhaSummary.tsx:111` | `P 2.50` | `<PriorityScore value=… />` |
| `workspace/OpportunityQueuePane.tsx:358` | bare `2.50` in the queue | **Keep the bare number in each row**: the queue is dense and the number column repeats. Add a column caption `priority` (`text-2xs text-fg-subtle`) once, right-aligned in the queue's header row above the numbers, and keep the existing `title`. |
| `SolutionOptionsComparison.tsx`, `AhaSummary.tsx:158` | already sit under a `Priority` label | no change |

`workspaceInteractions.test.tsx` reads the queue number text, so the queue row text must stay exactly `toFixed(2)`.

---

## 3. Home dashboard: activity

### 3.1 Data: `ProjectOverview.activity` (deliberate contract change)

Extend `ProjectOverview` in `src/types/signalspec.ts`:

```ts
export interface ProjectActivityDay {
  date: string;       // UTC 'YYYY-MM-DD'
  signals: number;    // new signals processed that day
  newIssues: number;  // issues first created that day
}

export interface ProjectOverview {
  // ...existing fields
  /** Last 14 UTC days, oldest first, always exactly 14 entries (zeros when quiet). */
  activity: ProjectActivityDay[];
}
```

**Source:** the existing ingest change log (`listIngestChangeLog(projectId)`, docs at `workspaces/{id}/ingestChangeLog`, shape `IngestChangeLogDoc { at, kind, newSignals, newIssueIds }`). For each entry with `at` in the window, add `newSignals` to `signals` and `newIssueIds.length` to `newIssues`, bucketed by `at.slice(0, 10)`. Rebuild entries contribute only `newIssueIds`; their `newSignals` are ignored.

- Put the bucketing in a **pure, exported helper** `buildActivitySeries(changelog, now: Date, days = 14): ProjectActivityDay[]` next to `computeSinceLastVisit` (wherever that lives today) and unit-test it: empty log, entries outside the window, multiple entries on one day, the rebuild rule, and UTC day boundaries.
- `getProjectOverview` reads the change log once and calls the helper. Demo workspaces return 14 zero days.
- Hosted cost: one extra small collection read per project; no LLM. Don't add a new API route: the data rides on the existing `GET /api/projects/overview`.

### 3.2 Layout (top to bottom, single column, `max-w-[880px]` unchanged)

```
Good evening, ada                                        (unchanged greeting)
3 projects · 2 new issues since your last visit

┌──────────────┬──────────────┬──────────────┬──────────────┐
│ 128          │ 6            │ 14           │ 41           │   ← Pulse (new)
│ signals      │ new issues   │ waiting      │ accounts     │
│ ▁▂▁▃▅▂▇ 14d  │ ▁▁▂▁▁▃▁ 14d  │              │              │
└──────────────┴──────────────┴──────────────┴──────────────┘

Activity · last 14 days                         [All projects ▾]   ← new
┌──────────────────────────────────────────────────────────────┐
│  ▇                                                            │
│  ▇     ▃        ▅    •           ▂              ▇   •         │
│  ▇  ▁  ▃  ▂  ▁  ▅  ▃ ▃  ▁     ▂  ▂  ▁        ▃  ▇  ▃          │
│ Dec 6                                              Dec 19     │
│ ■ signals   • new issue                                       │
└──────────────────────────────────────────────────────────────┘

Catch up                                                (unchanged, priority label fixed)
Your projects                                           (cards gain a sparkline)
```

#### A. Pulse (4 stat tiles)

- `section aria-labelledby="pulse-heading"`, with a visually hidden `h2` reading "Pulse".
- One `Card` with `grid grid-cols-2 sm:grid-cols-4 divide-x divide-line` (on mobile use a 2×2 grid with `gap-px bg-line` so dividers stay clean). Each tile has `px-4 py-3`.
- Tile content: the number (`font-mono text-[22px] leading-tight tabular-nums text-fg`), the label (`text-meta text-fg-subtle`), then for the first two tiles a `Sparkline` (§3.3) 64×18 with the caption `14d` (`text-2xs text-fg-faint`).
  1. **signals**: the sum of `activity[].signals` across all projects (the last 14 days, not the all-time count).
  2. **new issues**: the sum of `activity[].newIssues` (last 14 days).
  3. **waiting**: the sum of `pendingCount`. When it's above 0 the number is `text-warning`. The label reads `waiting to process`.
  4. **accounts**: the sum of `accountCount`. The label reads `accounts heard from`.
- Number semantics: show `0`, never a blank. While loading, show the existing pulse skeleton (`h-[76px]`).

#### B. Activity chart

- `section aria-labelledby="activity-heading"`. The header row has `h2` "Activity" with a muted ` · last 14 days` suffix (`text-meta font-medium text-fg-subtle`). On the right, when there are ≥2 projects, a native `<select>` styled like `Input` at `sm` size, `aria-label="Activity for"`, with options `All projects` plus each project name. The selection lives only in component state.
- `Card` with `p-5`. Inside it, a hand-rolled **SVG bar chart** (no chart dependency) in a new file `src/components/dashboard/ActivityChart.tsx`.
  - `viewBox` width 100% responsive (use `preserveAspectRatio="none"` for the bars and plain HTML for the labels), height 140px.
  - 14 bars, gap 30% of the slot, `rx=2`. Bars use `fill-info-solid/70`, and the hovered or focused bar uses `fill-info-solid`. A zero day draws a 2px `fill-line-strong` stub so the timeline reads as continuous.
  - **New issues**: a 6px `fill-warning-solid` dot centred 6px above the bar for each day with `newIssues > 0`. When `newIssues > 1`, add a tiny mono count next to the dot.
  - Y scale: `max(4, maxSignals)` so a single signal doesn't fill the chart. Draw one faint gridline at the max value (`stroke-line`), labelled on the left in `text-2xs font-mono text-fg-faint`.
  - X labels: only the first and last day (`Dec 6`, `Dec 19`) in `text-2xs text-fg-subtle`, formatted with `toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })`.
  - Legend under the chart: `■ signals` and `• new issue` in `text-meta text-fg-subtle`.
  - **Tooltip**: hovering or focusing a bar shows a small `rounded-md bg-surface px-2 py-1 shadow-raised text-meta` box above the bar: `Dec 14 · 12 signals · 1 new issue`, with mono numbers.
  - **Keyboard and screen readers**: each bar is a focusable `<rect tabIndex={0} role="img" aria-label="Dec 14: 12 signals, 1 new issue">`, and ←/→ moves focus between bars. Also render a visually hidden `<table>` with the same data.
  - **Empty state**: when all 14 days are zero, skip the chart and show a single line inside the card: `No new feedback processed in the last 14 days.` with a secondary sm `Add feedback` link to the most recently updated project.

#### C. Project cards

- Under the existing `issues · signals · accounts` stats, add one row: `Sparkline` (full card width, height 24) of `activity[].signals`, with a right-aligned caption `+12 this week` (the sum of the last 7 days, `text-meta text-fg-subtle`, mono number). Show the caption `quiet this week` when the sum is 0.
- The rest of the card is unchanged.

### 3.3 `Sparkline` component

`src/components/dashboard/Sparkline.tsx`: a pure SVG polyline with a soft area fill.

- Props: `values: number[]`, `width?`, `height?`, `className?`, and `label: string` (used as `aria-label` with `role="img"`).
- Stroke `stroke-info-solid` 1.5px, fill `fill-info-solid/10`, plus a 2px dot on the last point. A flat zero series draws a centred `stroke-line-strong` line.
- No axes, labels or interaction.

### 3.4 Not in scope

No date-range picker, no per-segment breakdown, no new API route, no chart library, and no persisting the project filter.

---

## 4. Sidebar: collapsed rail redesign

### 4.1 Fix the trap

- **Expand stays reachable at the top.** In the collapsed rail, the first element is the expand button, in the exact spot where the collapse button sits when expanded (top row). Use `PanelLeftOpen` at 16px in a 32px square hit area, with `aria-label="Expand sidebar"` and `title="Expand sidebar ([)"`.
- **The whole rail opens it.** Clicking empty rail background (not a button or link) also expands. Implement this with an `onClick` on the `nav` that checks `event.target === event.currentTarget` or a spacer element.
- **Before changing anything**, reproduce the bug in the real app (collapse on `/projects` and on a project page) and note why the old bottom toggle was unreachable. If the root cause is a layout bug (e.g. `h-full` not resolving inside the `overflow-y-auto` aside, so the toggle sits below the fold), fix that too. The rail must fill the viewport height, with its footer pinned to the bottom.
- The `[` shortcut keeps working in both directions.

### 4.2 Rail layout (width 56px, `items-center`, `py-3`, `gap-1`)

```
 ┌────┐
 │ ⇥  │  expand (top)
 │────│  hairline (w-6 border-t border-line, my-2)
 │ ⌂  │  Home
 │────│
 │ CH•│  project avatars (status dot at the corner)
 │ AC │
 │ ┄+ │  new project (dashed)
 │────│
 │ D  │  Dub (demo)
 │    │
 │    │  (flex-1 spacer: clicking here expands)
 │ ⚙  │  Settings
 │ ◉  │  GitHub avatar
 └────┘
```

- **Icon buttons** (expand, Home, Settings): `size-8 rounded-lg`, icon 16px, `text-fg-subtle hover:bg-surface-hover hover:text-fg`. Active Home: `bg-surface text-fg shadow-paper`.
- **Project avatar:** `size-8 rounded-lg`, sans `text-[11px] font-semibold tracking-tight` (not mono). Use the first letter of the first two words (`Chess Lab` → `CL`; single word → first two letters). Default: `bg-surface text-fg-muted shadow-paper`; hover `text-fg shadow-raised`. **Active:** `bg-fg text-canvas` (solid ink chip) plus a 3px `bg-info-solid` pill on the rail's left edge, vertically centred on the avatar (`absolute -left-3 h-4 w-[3px] rounded-r`).
- **Status:** reuse the `sidebarGlyph` result per project and render it as a 7px dot with a 2px `ring-canvas` at the avatar's top-right corner: `bg-info-solid` (unseen), `bg-warning-solid` (waiting; no count in the rail), `bg-danger-solid` (error), and a spinning 10px `LoaderCircle` for processing. Keep `sr-only` text plus the `title`.
- **Tooltip:** native `title` = project name (plus status label if any), and an `aria-label` with the same text.
- **New project:** `size-8 rounded-lg border border-dashed border-line-strong text-fg-subtle hover:border-fg-subtle hover:text-fg` with a `Plus` icon. Keep today's behaviour (expands the sidebar, then opens the inline create form; upgrade gate when locked).
- **Demo:** below a hairline, a `D` avatar using the same avatar style, linking to `/projects/<demo>?entry=demo`.
- **Footer** (after the spacer): Settings icon link to `/settings`, then the 24px round GitHub avatar (`title="@login"`). Clicking the avatar expands the sidebar so the account menu is reachable there. When signed out, show a `Github` icon button that links to the login URL.
- The credit meter is hidden in the rail (it's visible when expanded).
- **Overflow:** many projects scroll inside the middle group (`overflow-y-auto` on the avatar list only), so expand, Settings and avatar never scroll away.
- **Width animation:** `transition-[width] duration-150 ease-snappy` on the `aside` (`w-14` collapsed, `w-[248px]` expanded). Don't animate the content.

### 4.3 Keep

- `nav aria-label="Projects"`, `data-project-link` on project links, `aria-current="page"` on the active item, and the labels `Expand sidebar`, `Collapse sidebar`, `New project`, `Home` (tests rely on these).
- No `localStorage`. The collapsed state stays in memory as today.

---

## 5. Acceptance

- A first-time viewer can tell what every number on `/projects` means without hovering.
- The dashboard answers "what's been going on?" at a glance: the Pulse, the 14-day chart, and a sparkline on each project.
- Collapsing then expanding the sidebar works with the mouse (top button or empty rail), with the keyboard (`[`), and at a short viewport height (700px).
- The full gate passes: `npm run lint && npx tsc --noEmit && npm test && npm run build`, with new tests for `buildActivitySeries`, `PriorityScore`, the activity chart's empty and populated states, and rail expand.
