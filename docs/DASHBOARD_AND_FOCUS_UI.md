# Home dashboard and focused project workspace

_Design spec · 2026-12-19 · Scope: `/projects` (new home dashboard) and `/projects/[projectId]/**` (calmer workspace). Builds on the Paper & Ink rubric in [`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md) and [`PROJECTS_UI_UX.md`](PROJECTS_UI_UX.md); every rule there still applies (semantic color only, mono + `tabular-nums` for ids/scores/counts, one primary action per view, whitespace before lines)._

## 1. Problem

1. **Sign-in drops you into work.** `/projects` server-redirects to the most recently updated project, so the first thing a returning user sees is a dense workspace for one project they may not care about today.
2. **The workspace shows everything at once.** Header (name, repos, indexing, background status, signal/account counts, sync, credits, save, add feedback, evidence), an issues rail with lens switcher, since-last-visit bar and rich cards, a setup card, the Aha summary, and on an issue, four chapters stacked in one long scroll.

## 2. Principles for this pass

- **Arrive calm, choose, then focus.** Sign-in lands on a quiet home. A project opens only when the user picks one.
- **One question per screen.** Home: "what changed, and where do I want to go?" Project overview: "which issue next?" Issue: "the step I'm on right now".
- **Show the headline, hide the ledger.** Counts and scores appear as short sentences; detail lives one click away (drawer, expander, next step). Nothing is deleted, only demoted.

---

## 3. Home dashboard (`/projects`)

### 3.1 Behaviour

- `/projects` **no longer redirects**. Remove `latestProjectId()` + `redirect` from `src/app/projects/page.tsx` and the client `router.replace` in `ProjectsIndex.tsx`.
- Signed out → existing `SignInNotice`. Zero projects → existing `ProjectOnboarding`. Load error → existing `ProjectNotice` + Retry. One or more projects → the dashboard.
- The projects sidebar stays (it is the app shell); add a **Home** row at the top of `ProjectsSidebar` (house icon, `href="/projects"`, active when pathname is exactly `/projects`). Collapsed sidebar shows the icon only.
- Loading the dashboard does **not** record a visit (the visit watermark only advances when a project is opened, as today).

### 3.2 Layout (desktop, single column, `max-w-[880px]`, centered, `px-5 lg:px-10`, `pt-12 pb-24`)

```
Good evening, Ada                                         (font-display, display-sm)
3 projects · 5 new issues since your last visit           (text-meta fg-muted, mono numbers)

── Catch up ────────────────────────────────────────────────
┌ paper card ────────────────────────────────────────────────┐
│ acme-web            4 new issues · 12 new signals  Open → │
│   CL-07  Export to CSV times out          ▲ new   P 2.41  │
│   CL-02  SSO login loop                   ↑ 3→1   P 2.10  │
│ billing-svc         1 issue grew by 6 signals      Open → │
│   CL-04  Invoice PDFs missing VAT         +6      P 1.88  │
└────────────────────────────────────────────────────────────┘
(If nothing changed anywhere: one quiet line — "You're all caught up." with a check icon in success color. No empty card.)

── Your projects ───────────────────────────────── [+ New project]
┌ card ───────────────┐ ┌ card ───────────────┐
│ acme-web        ●   │ │ billing-svc         │
│ 2 repos             │ │ 1 repo              │
│                     │ │                     │
│  14   issues        │ │   6   issues        │
│ 212   signals       │ │  48   signals       │
│  37   accounts      │ │  11   accounts      │
│                     │ │                     │
│ Top: Export to CSV… │ │ Top: Invoice PDFs…  │
│ Processed 12m ago   │ │ 3 waiting           │
│ [Open]   Details ▾  │ │ [Open]   Details ▾  │
└─────────────────────┘ └─────────────────────┘
```

- **Greeting**: "Good morning/afternoon/evening, {first name or login}" from `useAuthMe()` (use whatever name/login field `me` exposes; fall back to no name). Subline: project count and total new issues (omit the new-issues clause when 0).
- **Catch up** section: only projects whose overview has `sinceLastVisit` with any change. Per project: name, one sentence (`N new issues · M new signals`, or `K issues grew`, or `K issues moved`), an `Open →` text link, then up to **3** changed issues: mono id, title (truncate), a change marker (`new` info badge / `↑ 3→1` mono / `+6` mono), and the score `P x.xx` in mono fg-muted. Clicking an issue goes straight to `/projects/{id}/issues/{issueId}`. Order projects by number of changes desc.
- **Your projects** grid: `grid gap-4 sm:grid-cols-2`. Each card is one `Card` (paper). Contents:
  - Name (13px semibold) + status dot when processing/unseen/error (reuse `sidebarGlyph` semantics from `BackgroundStatus.tsx`), repo count in meta.
  - A stat stack: issues / signals / accounts, number in mono tabular-nums `text-[20px]` fg, label in meta fg-subtle. Exactly these three numbers; nothing else large.
  - `Top: {title of #1 issue}` single line, truncated. Hidden when there are no issues; replaced by the next step ("Index a repo to start", "Add feedback to find issues", "N items waiting").
  - One status line in meta: "Processed 12m ago" / "N waiting" / "Processing…" / "Paused".
  - Actions: one primary `Open` button → `/projects/{id}`; a ghost `Details` disclosure (`aria-expanded`) that expands **in place** to show: repos (RepoChip list with index status), top 3 issues (id, title, score, link), pending/stored counts, and a `Settings` ghost button (`openSettings(id)`). Only one card expanded at a time.
  - Card order: projects with new changes first, then by `updatedAt` desc (same as the list).
- **New project** button opens the existing create flow used by the sidebar (reuse; don't duplicate logic — if the sidebar's create form is local state, expose a small `onCreate` path or route to it; simplest acceptable: focus the sidebar's create input / open the same ConnectRepoDialog the onboarding uses).
- The demo project is not on the dashboard; keep the sidebar's demo entry.
- Loading: greeting skeleton + two card skeletons (`animate-progress-pulse rounded-paper bg-surface-hover`), `role="status"` "Loading projects…". Overview failure for a single project: card still renders from the list item, stat area shows "Couldn't load stats" + small Retry.
- Mobile: same column, cards stack, 16px gutters.

### 3.3 Data: `GET /api/projects/overview`

New route `src/app/api/projects/overview/route.ts` (GitHub session required via `requireGitHubSession`, errors via `mapProjectError`). New types appended to `src/types/signalspec.ts`:

```ts
/** One changed or top issue on the home dashboard. */
export interface ProjectOverviewIssue {
  id: string;
  title: string;
  /** Balanced-lens priority score and 1-based rank (engine `rankClusters`). */
  priorityScore: number;
  rank: number;
  signalCount: number;
  change?: { kind: "new" } | { kind: "moved"; fromRank: number; toRank: number } | { kind: "grew"; addedSignals: number };
}

/** Condensed per-project stats for `GET /api/projects/overview`. */
export interface ProjectOverview {
  projectId: string;
  issueCount: number;
  signalCount: number;        // verified, non-excluded signals
  accountCount: number;       // engine deduper unique accounts
  pendingCount: number;
  storedCount: number;
  background: WorkspaceBackgroundStatus;
  topIssues: ProjectOverviewIssue[];     // top 3 by balanced rank
  sinceLastVisit: {
    since: string;
    newSignals: number;
    newIssueCount: number;
    movedCount: number;
    grownCount: number;
    changedIssues: ProjectOverviewIssue[]; // up to 3, new first, then moved up, then grew
  } | null;               // null when no visit yet or no changes
}

export interface ProjectsOverviewResponse {
  overviews: ProjectOverview[];
  /** Project ids whose overview failed to load (dashboard shows a per-card retry). */
  failed: string[];
}
```

Server implementation (minimal): new `getProjectOverview(projectId, githubUserId)` in `src/lib/db/firestore.ts` that calls the existing `getHydratedWorkspace(projectId, { githubUserId })` and condenses it with the pure engine (`rankClusters(latestRun.clusters, latestRun.signalUnits, "balanced")`, deduper for accounts — mirror how `useWorkspaceState` derives `effectiveSignals`/`dedupResult`, reusing the same engine functions, not re-implementing them). The route lists projects with `listProjectsForUser`, then maps with concurrency ≤ 4 (`Promise.allSettled` over chunks), collecting failures into `failed`. It must not write anything (no visit recording). Never include feedback text, repo graphs or source in the response. Add `projectsApi.overview()`.

Tests: route test (auth required → 401; condensed shape; failed ids; no visit write) next to existing API tests; dashboard component tests; update `src/app/projects/__tests__/page.test.tsx` (no redirect any more).

---

## 4. Focused workspace (`/projects/[projectId]/**`)

### 4.1 Header: one calm line

```
← Home   acme-web  · 2 repos          ● Processed 12m ago         [Add feedback]  [⋯]
```

- Left: `← Home` link (`/projects`, ghost, 13px) then the project name (keep the `h1` on overview / `span` on issue contract) and the repo-count settings button (unchanged).
- Middle: **only** the `BackgroundStatus` chip (unchanged component) and `indexing` spinner when active. Remove the `N signals · N accounts` stat text and unverified-dedup dot from the header (they move to the Evidence drawer header / issue view where they're already shown); keep `Sync failed` badge (it's an error state).
- Right: `Add feedback` (ghost, with pending count pill — unchanged) and a `⋯` "More" menu button (`aria-label="More"`, `aria-haspopup="menu"`). Menu items: **Evidence (N)** (opens evidence drawer — the button keeps accessible name starting with "Evidence"), **Project settings**, credit meter row (`CreditMeter`, non-demo), **Save this project** (anon only). Menu closes on Escape/outside click and returns focus to the trigger. If a test or tour needs Evidence directly, keep a visually-hidden-on-mobile ghost Evidence button on `xl` only; prefer the menu.

### 4.2 Project overview (no issue selected): one column, not three panes

Drop the side-by-side rail + main on the overview. Render a single centered column (`max-w-[760px]`):

1. **Setup nudge** — `ProjectSetupCard` only while setup is incomplete (it already hides itself when done; keep that). First-run (`?entry=try`) is unchanged.
2. **What's new** — the since-last-visit bar (existing `SinceLastVisitBar` content via `OpportunityQueuePane`'s `sinceLastVisit` prop) as a single dismissible line above the list. No separate panel.
3. **Start here** — the #1 issue as one paper card: title (display serif), one verbatim quote, one meta sentence (`9 accounts · Missing capability · P 2.41`), primary `Open issue` button. This replaces the 3-up `AhaSummary` on desktop (AhaSummary can render with a `limit={1}`-style prop, or the card is built from the same pieces; keep the upgrade/credit upsell out of this card — the credit meter lives in the ⋯ menu).
4. **More issues** — the existing `OpportunityQueuePane` list, but showing **5** rows by default with a `Show all N issues` button. Rows show title + one meta line only; the lens switcher shrinks to a small `Sort: Balanced ▾` segmented control at the list header (keep `1/2/3` shortcuts and the existing lens button accessible names). Overrides (merge/split/edit modules) stay behind the existing per-row override toggle.

### 4.3 Issue view: one step at a time

- **No issues rail** while an issue is open, at every breakpoint. A slim bar replaces it: `← All issues` (to overview) · `Issue 2 of 14` (mono) · `‹ ›` prev/next buttons (same as `k`/`j`, which stay). `Esc` still returns to the list.
- **Steps, not a scroll.** `ChapterNav` becomes real step tabs (keep: buttons only, no %, no gate counts, no radios, no headings; locked steps disabled). Exactly **one** chapter renders at a time: `Issue` → `Approach` → `Decisions` → `Ship`. Current step lives in the URL as `?step=approach|decisions|ship` (default `issue`, omitted), so back/forward and reloads work and `?resume=solve` keeps working (resume lands on `approach`).
- Each step ends with a single primary `Continue to {next}` button (disabled until the step's done condition, with a one-line reason), and `Back` ghost. The existing primary actions inside a step (Generate options, choose option, resolve gates, copy CLI) remain the step's primary action; the Continue button is secondary when that action hasn't happened yet and becomes primary once it has.
- `SolutionOptionsComparison` currently renders both the `chapter-opportunity` and `chapter-approach` sections; add a `view: 'issue' | 'approach'` prop so the shell renders one. Keep the element ids, `#issue-title` focus behaviour and section aria-labels.
- Inside the Issue step, demote: score breakdown, formula, fingerprint and override tools sit behind a `Details` disclosure (most of this is already progressive; just make sure the default view is title, problem statement, 2 quotes, `Touches` line, and the step action).
- `DemoTour` (Issue → Approach → Ship) must drive the step URL instead of scrolling.

### 4.4 Must keep

All ARIA labels, roles, `data-*` hooks and keyboard shortcuts listed in `WORKSPACE_UI_UX_REDESIGN.md` §5.2 and current tests, except where this spec explicitly changes behaviour — update those tests to the new behaviour rather than deleting them (e.g. tests that read Section 3/5 patches or the handoff panel must first move to the Decisions/Ship step).

---

## 5. Out of scope

No changes to scoring, the engine, billing rules, background ingestion, or the landing page. No new dependencies.
