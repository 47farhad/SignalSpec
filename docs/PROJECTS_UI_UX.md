# Projects UI/UX: multi-repo projects, sidebar, issues

_Design spec · 2026-12-18 · Scope: landing CTA, the signed-in app shell, project/repo management, and the move from "workspace = one repo" to "project = N repos". Visual system: unchanged "Paper & Ink" ([`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md)); every token, primitive and chapter style there still applies._

> **Status:** design only. No `src/` file changed. Backend contracts in §7 are the minimum the UI needs; the backend owner finalizes names. Contract changes to `src/types/signalspec.ts` / `src/lib/constants.ts` are deliberate and listed in §7.

---

## 1. Principles for this change

1. **One new idea only: the project.** Everything below a project (feedback → issues → solve → spec → handoff) works exactly as the workspace does today. Users learn one sidebar, nothing else.
2. **Reuse the workspace whole.** The current split (queue rail + 4-chapter detail) becomes the project's main area. Only its header, the Stage 0 card and copy change.
3. **Repo context is text, never color.** Repos are told apart by a neutral mono `RepoChip` (`dub`, `owner/repo` on hover). No per-repo hues (semantic-color rule).
4. **Quiet status.** Indexing state is a 6px dot or a 12px spinner; words appear only on hover, focus, or when action is needed.
5. **No new dependencies, no new paywalls.** Native `<details>`, existing `ModalShell`/`DrawerShell`/`useDialogBehavior`, existing BYOK + mock Vertex flow.

Vocabulary in UI copy: **Project**, **Repositories / repos**, **Feedback**, **Issues** (was "opportunities"/"clusters"), **Solve**. Code keeps `OpportunityCluster` etc.; only visible copy changes. "GitHub issue" is always written with "GitHub" to avoid confusion.

---

## 2. Information architecture and routes

| Route | Who | Renders |
|---|---|---|
| `/` | everyone | Landing. Primary `Sign in with GitHub`; secondary `Explore the demo project`. Signed in: primary becomes `Open your projects`. |
| `/projects` | signed in | Redirect (server) to the most recently updated project. Zero projects → onboarding (§5.1) in the app shell. |
| `/projects/[projectId]` | owner | App shell + project main area, no issue selected. |
| `/projects/[projectId]/issues/[issueId]` | owner | Same, issue selected (`issueId` = cluster id, e.g. `CL-03`). |
| `/projects/demo-dub` (+ `/issues/[id]`) | everyone | Read-only demo project "Dub (demo)" with one repo `dubinc/dub`, from `createDemoDubWorkspaceSnapshot()`. `?entry=demo` keeps the replay toast. |
| `/workspace/demo-dub` | legacy | `permanentRedirect('/projects/demo-dub?entry=demo')`. |
| `/workspace/[id]` | legacy | `permanentRedirect('/projects/[id]')`. Backend serves a legacy `WorkspaceDoc` as a one-repo project (same id). Expired anonymous workspaces → "Project not found" (§5.6). |

**State across list ↔ detail.** The stateful shell (`useWorkspaceState`, SSE streams) lives in `src/app/projects/[projectId]/layout.tsx`, which Next keeps mounted across `/projects/[id]` ↔ `/issues/[issueId]`. Both `page.tsx` files return `null`; the shell reads `issueId` via `useParams()`. A running solve stream survives navigation between issues of the same project.

**Auth gates.** OAuth callback `returnTo` defaults to `/projects`. A signed-out visitor on `/projects/[id]` (non-demo) sees the shell with only the Demo section in the sidebar and a centered card in main: "Sign in to open this project" + `Sign in with GitHub` (`/api/auth/github/login?returnTo=<current path>`). No silent redirect to GitHub.

---

## 3. Layout

### 3.1 Landing hero (`/`)

```
┌──────────────────────────────────────────────────────────────────────────┐
│ ◰ SignalSpec   How it works  Why SignalSpec  Privacy   GitHub [Try the demo] │  LandingHeader
├──────────────────────────────────────────────────────────────────────────┤
│  for technical founders & product engineers                              │
│  Codebase-aware product decisions & executable specs        (h1, kept)   │
│  Group your repos into a project, paste customer feedback, get           │
│  prioritized issues and specs your coding agent can execute.             │
│                                                                          │
│  [ ⌥ Sign in with GitHub ]   [ Explore the demo project → ]              │
│  Read-only access to the repos you choose · keys stay in this tab        │
│                                                                          │
│  Pipeline ……… (PipelineArchitecturePreview, kept)                        │
│  Compare  ……… (CompetitiveWedgeMatrix, kept)                             │
└──────────────────────────────────────────────────────────────────────────┘
```
- Primary: `<a href="/api/auth/github/login?returnTo=/projects">` with `buttonClasses('primary','lg')`, GitHub icon.
- Secondary: `Link` to `/projects/demo-dub?entry=demo`, `buttonClasses('secondary','lg')`. Caption under it (`text-meta text-fg-subtle`): "No sign-in needed · dubinc/dub, pre-indexed".
- The "Get started / Choose an entry path" section and `ThreePathOnboarding` are removed. The nav item `Get started` is removed.
- Signed in (`auth/me.authenticated`): hero primary = `Open your projects →` (`/projects`); header shows avatar + `Open projects`.
- OAuth not configured (`auth/me.githubOAuthConfigured === false`): primary renders disabled with caption "GitHub sign-in isn't configured on this server." and the demo button is promoted to `primary`.
- `/?authError=<code>`: a `role="alert"` danger-tint line above the CTAs: "GitHub sign-in didn't complete. Try again." (code in `title`).

### 3.2 App shell (≥1280px, issue selected)

```
┌ sidebar 248px ───────┬ main ─────────────────────────────────────────────────────────────┐
│ ◰ SignalSpec      «  │ Billing revamp  ⎇ 3 repos     24 signals · 12 accounts   Add feedback  Evidence 24  │ 52px project header
│                      ├ issues rail 340px ───────┬ detail (own scroll) ────────────────────┤
│ Projects          +  │ Issues         4 issues  │ ① Issue  ② Approach  ③ Decisions  ④ Ship│
│ ▾ Billing revamp  ⚙  │ [Balanced|Stop Churn|QW] │ ╭ paper ────────────────────────────╮   │
│     ● dub            │ Default mix of impact…   │ │ Issue #1 · Balanced               │   │
│     ◌ api            │                          │ │ Invoice export times out (h1)     │   │
│     ⟳ billing-worker │ #1 Invoice export ti…    │ │ 9 accounts · Bug in flow · …      │   │
│ ▸ Mobile app      ⚙  │    9 accts · dub +1 1.84 │ │ Touches  [dub] [api]              │   │
│ ▸ Docs site       ⚙  │ #2 …                     │ ╰───────────────────────────────────╯   │
│                      │                          │ Choose an approach …  (chapters as today)│
│ Demo                 │                          │                                         │
│ ▸ Dub (demo)         │                          │                                         │
│ ──────────────────── │                          │                                         │
│ ● Anthropic   @login │                          │                                         │
└──────────────────────┴──────────────────────────┴─────────────────────────────────────────┘
```
- Root `flex h-screen bg-canvas`. Sidebar `w-[248px] shrink-0 border-r border-line bg-canvas overflow-y-auto` (canvas, not paper: it is the desk's margin). Collapsed: `w-[52px]` icon rail (mark, project initials in 28px `rounded-md bg-surface-hover` squares with `title`, `+`). Toggle `«`/`»` ghost icon button, `aria-label="Collapse sidebar"` / `"Expand sidebar"`, shortcut `[`. Collapse state is React state only (no storage).
- Main = today's `WorkspaceShell` minus its header row, with the new project header (§4.2). Issues rail `xl:w-[340px]` (was 360/384, to give the detail column room next to the sidebar). Option grid switches to `grid-cols-[repeat(auto-fit,minmax(240px,1fr))]` so it reflows by available width, not viewport.

### 3.3 Sidebar, expanded project

```
Projects                                   +        ← h2 text-meta font-medium fg-subtle; + = New project
▾ Billing revamp                           ⚙        ← selected: bg-surface shadow-paper, ink text
    ● dub                                           ← RepoRow: dot + mono repo name (owner in title)
    ◌ api                     Not indexed           ← label shown only for not_indexed/failed, text-meta
    ⟳ billing-worker                                ← indexing: 12px spinner text-info
    ✕ legacy-sync             Failed · Retry        ← danger dot; Retry ghost (text-meta)
    + Add repositories                              ← ghost, opens Project settings (§3.4)
▸ Mobile app                               ⚙        ← ⚙ revealed on row hover/focus/selected
[ New project name…  ]  ↵                           ← inline create row (after +)
```
- Row = `▸` disclosure button (`aria-expanded`, `aria-controls`, `aria-label="Show repositories in {name}"`) + project `Link` (`aria-current="page"` when active; `text-[13px] truncate`) + `⚙` icon button (`aria-label="Project settings for {name}"`). Active project auto-expands on navigation; others remember their toggle for the session in memory.
- RepoRow is a button that opens `RepoGraphDrawer` for that repo (disabled with `title="Not indexed yet"` until indexed). Status dot: indexed `bg-success-solid`, not indexed `ring-1 ring-fg-faint`, failed `bg-danger-solid`; each has `sr-only` text ("indexed at a1b2c3d", "not indexed", "indexing", "indexing failed").
- Demo section: same row style, read-only (no ⚙). Always visible, signed in or not.
- Footer (sticky bottom, `border-t border-line px-3 py-2`): key status ghost button (`● Anthropic` / `● Add key`, moved from the workspace header) and account: avatar 20px + `@login` (mono) → small popover with `Manage GitHub access ↗` and `Sign out` (`POST /api/auth/github/logout`). Signed out: a `Sign in with GitHub` secondary button replaces the account block.

### 3.4 "Project settings" dialog (create follow-up, ⚙, "+ Add repositories", `⎇ 3 repos`)

One dialog handles rename, repos and delete, so the sidebar needs no menu component. `ModalShell` with new additive `width: 'xl'` (`max-w-2xl`, 672px); below `sm` it is full-screen.

```
Project settings                                                           ×
Billing revamp ________________________________   (Input, label "Project name")

Repositories                                                     3 of 5
  ● dub            dubinc/dub · indexed a1b2c3d                 Remove
  ⟳ api            dubinc/api · indexing 40% ▓▓▓░░░            Remove
  ✕ legacy-sync    acme/legacy-sync · Indexing failed  Retry    Remove

[ 🔍 Search your repositories…                                          ]
Suggested for “Billing revamp”
  dubinc/billing-worker   Name matches “billing” · Same owner as dubinc/dub    [ Add ]
  dubinc/stripe-hooks     Shares topics: payments, saas                         [ Add ]
All repositories · 48                                       recently updated
  acme/website   🔒  TypeScript · updated 3d ago                               [ Add ]
  …  (virtualization not needed; cap render at 200, filter narrows)
Can't find a repo?  Manage GitHub access ↗

Add a public repo by URL
[ https://github.com/owner/repo                         ]  [ Add ]
─────────────────────────────────────────────────────────────────────────────
Delete project                                      Changes save as you go   [ Done ]
```
- **Immediate save.** Rename saves on blur/Enter (`PATCH`); Add/Remove apply at once with optimistic rows. Remove shows a toast "Removed dubinc/api · Undo" (8s). Adding starts indexing automatically when a BYOK key or passcode is present; otherwise the row reads "Not indexed · Add an API key" (link opens BYOK).
- **Limit.** `MAX_REPOS_PER_PROJECT = 5` (new constant; Stage 1–2 prompt budget holds ≤5 RepoGraph summaries). At 5, `Add` buttons disable with `title="A project can hold up to 5 repositories"`.
- **Suggestions** (top 5, score ≥ 3, deterministic §6.3). Each row shows a one-line reason (`text-meta text-fg-subtle`, up to two reasons joined by ` · `). Hidden when nothing qualifies. Search filters suggestions and the full list together.
- **Rows**: `font-mono text-[13px]` full name, `Lock` icon if private, meta `{language} · updated {relative}` (+ `Fork` / `Archived` neutral pill). Button `aria-label="Add {fullName}"` / `"Remove {fullName}"`.
- **Public URL**: `Input mono`, validated with `GITHUB_PUBLIC_REPO_REGEX`; invalid → inline `text-danger` "Use https://github.com/owner/repo". Already present → "Already in this project".
- **Delete project**: danger ghost at footer-left → confirm `ModalShell` (stacked): title "Delete “Billing revamp”?", body "Its feedback, issues and specs are deleted. Your GitHub repositories are not touched.", buttons `Cancel` / `Delete project` (danger, but filled `bg-danger-solid text-white` in this one place). After delete → `/projects`.

### 3.5 Issues list (the rail) and project header

```
Billing revamp  ⎇ 3 repos  ⟳ 1 indexing        24 signals · 12 accounts •     Add feedback   Evidence 24
───────────────────────────────────────────────
Issues                                  4 issues
[ Balanced | Stop Churn | Quick Wins ]
Default mix of customer impact and engineering effort.

#1  Invoice export times out on large teams        ↑2
    9 accts · Est. E0 2.4 · Bug in flow · dub +1  1.84
    [S-01] [S-04] [S-06] +2                 Edit / Override ⌄
```
- Project header (`<header>`, 52px): project name `text-[13px] font-semibold` (**not** a heading on detail; it is the `h1` only on the list/overview state when no issue is selected), `⎇ 3 repos` ghost button → Project settings, `⟳ 1 indexing` quiet `text-meta text-info` while any repo indexes. Center meta sentence and the right actions stay exactly as today, with `Ingest feedback` → `Add feedback`. The demo keeps `Pre-Indexed Demo`.
- **Strategy lens lives in the issues rail header** (as today): it re-ranks the list in place with the FLIP animation, persists per project (`activeLens` via `PATCH …/overrides`), and `1/2/3` work anywhere in the project. On the detail chapter the eyebrow reflects it ("Issue #1 · Stop Churn").
- Row: unchanged layout; meta line appends repo context: one `RepoChip` for the first repo + `+N` (`title` lists all). Never the first item of the meta line (C-7 start-anchor rule).
- Selecting a row = `router.push('/projects/{id}/issues/{clusterId}')` from the existing `onSelectCluster` (the `<button aria-current>` wrapper stays).

### 3.6 Issue detail + solve (chapters kept)

```
① Issue  ② Approach  ③ Decisions  ④ Ship                                   ← "Opportunity" → "Issue"
╭ paper ───────────────────────────────────────────────────────────────────╮
│ Issue #1 · Balanced                                                      │
│ Invoice export times out on large teams                         (h1)     │
│ 9 accounts · Bug in existing flow · Est. effort 2.4                      │
│ Touches  [dub] apps/web/lib/export.ts  [api] src/jobs/invoice.ts  +3     │ ← new line, mapped modules
│ Summary with [S-04] chips… · Evidence [S-01][S-04]… View in transcript → │
╰──────────────────────────────────────────────────────────────────────────╯
Choose an approach                                          Show details ⌄
  (empty) Explore three ways to solve this  ·  [ Solve this issue ]          ← was "Generate solution options"
  Option B · Architectural      Effort 3.1 · 6 files in 2 repos · resolves 7/9
    details → impacted files grouped:  dubinc/dub (4)   dubinc/api (2)
Decisions + spec (InteractiveSpecCompiler) → section 2 table grouped by repo
Ship (DualHandoffPanel) → one block per target repo (§4.5)
```
- **RepoChip** before every path in: Chapter 1 "Touches" line, option file rows, spec section 2 table (group header rows `dubinc/dub · 4 files`, `colSpan` full width, `bg-surface-raised text-meta font-medium`), module override rows, Evidence module chips. Single-repo projects render chips too (consistency; cheap).
- **Solve requires indexed repos.** If any repo of the issue's mapped modules is not indexed, `Solve this issue` is disabled with the caption "Index dubinc/api first." (existing `generateDisabledReason`).
- Missing issue (`issueId` gone after a re-run): detail shows "This issue changed after new feedback was added." + `Back to issues`.

### 3.7 Narrow and mobile

| Width | Sidebar | Issues rail / detail |
|---|---|---|
| ≥1280 (`xl`) | expanded (collapsible) | rail + detail side by side |
| 1024–1279 (`lg`) | expanded (collapsible) | one pane: list route shows rail full width; issue route shows detail full width with `← Issues` link at the top of the chapter nav |
| <1024 | off-canvas left drawer (`DrawerShell side="left"`, new additive prop), opened by `☰` (`aria-label="Open projects"`) in a 52px top bar that also shows the project name | one pane as above; header actions collapse to icon buttons with `aria-label` (as today) |

Pane hiding is CSS only (`hidden xl:flex` etc.); both panes stay mounted (redesign §5.3 "never unmount to hide").

---

## 4. Component inventory

### 4.1 Reused as-is
`src/components/ui/*` (Button, Badge, Card, Input, Kbd, MonoText, ProgressBar, SegmentedControl), `evidence/CitationChip.tsx`, `evidence/EvidenceDrawer.tsx` (feedback is project-wide, no repo logic), `workspace/StrategyLensSwitcher.tsx`, `workspace/SSEProgressRail.tsx`, `modals/BYOKSettingsModal.tsx`, `modals/MockCheckoutPanel.tsx`, `modals/GlobalModalsHost.tsx`, `modals/RepoGraphDrawer.tsx` (opened per repo from the sidebar).

### 4.2 Adapted (smallest diff)
| File | Change |
|---|---|
| `ui/ModalShell.tsx` | Additive `width: 'xl'` (`max-w-2xl`). |
| `ui/DrawerShell.tsx` | Additive `side?: 'right' \| 'left'` for the mobile sidebar. |
| `app/page.tsx`, `landing/LandingHeader.tsx` | Hero CTAs (§3.1); drop "Get started" section/nav; header CTA `Sign in with GitHub` / `Open projects`. |
| `workspace/WorkspaceShell.tsx` | Becomes the project main area: props `projectId`, `initialData?`, `entryMode?`; selected issue from `useParams()`. Header → project header (§3.5). Back arrow and RepoGraph header trigger removed (moved to sidebar). The Stage 0 "Index this repository" card is replaced by the per-repo status card (§5.3). Chapter label "Opportunity" → "Issue". |
| `workspace/OpportunityQueuePane.tsx` | Copy (`Issues`, `{n} issues`, empty state), RepoChip in meta, selection → route push. |
| `workspace/SolutionOptionsComparison.tsx` | Eyebrow `Issue #N`, "Touches" line, RepoChip on file rows, files grouped by repo in details, button `Solve this issue`, facts `… files in N repos` (only when N > 1). |
| `workspace/InteractiveSpecCompiler.tsx` | Section 2 table grouped by repo. Nothing else. |
| `workspace/FeedbackIngestionPanel.tsx` | Title and submit button `Add feedback`; description explains feedback is added to the project's rolling 150 KB corpus (shared by every repo) and re-analyzed together; shows `Project feedback: X KB of 150 KB` gauge alongside the per-submission gauge (150 KB cap per batch) and quiet note "Oldest feedback will drop off to make room." when the batch plus current corpus would exceed 150 KB. |
| `handoff/DualHandoffPanel.tsx` | Per-repo blocks (§4.5). |
| `hooks/useWorkspaceState.ts` | Holds `repoGraphs: Record<repoFullName, RepoGraph>` instead of one graph; module/path helpers split `owner/repo:path`. |
| `app/workspace/[id]/page.tsx` | Becomes the redirect (§2). |

### 4.3 New
| File | Purpose (~size) |
|---|---|
| `src/app/projects/layout.tsx` | App shell: sidebar + `children`; fetches `auth/me` + project list (S) |
| `src/app/projects/page.tsx` | Redirect to latest project or render onboarding (S) |
| `src/app/projects/[projectId]/layout.tsx` + `page.tsx` + `issues/[issueId]/page.tsx` | Mount `WorkspaceShell` once per project; pages return `null` (S) |
| `src/components/projects/ProjectsSidebar.tsx` | §3.3 incl. inline create, collapse, mobile drawer content (M) |
| `src/components/projects/ProjectSettingsDialog.tsx` | §3.4; reuses the fetch/filter/manage-link code from `PrivateRepoPickerModal` (M) |
| `src/components/projects/RepoChip.tsx` | `<span title={fullName} class="font-mono text-2xs rounded px-1 bg-surface-hover text-fg-muted">{name}</span>`; shows `owner/repo` when two repos in the project share a name (XS) |
| `src/components/projects/ProjectOnboarding.tsx` | Zero-project flow + getting-started checklist (§5.1–5.2) (S) |
| `src/lib/engine/repoSuggest.ts` + `__tests__/repoSuggest.test.ts` | Pure deterministic scoring + reasons (§6.3) (S) |

### 4.4 Retired
`landing/ThreePathOnboarding.tsx` (Path A → hero secondary CTA; Path B → "Add a public repo by URL" in Project settings; Path C → sign-in + repo picker). `modals/PrivateRepoPickerModal.tsx` (folded into Project settings). Anonymous 24h public-repo workspaces are no longer creatable from the UI. No workspace chapter is retired; all four remain.

### 4.5 Handoff with several repos
- Header unchanged (spec path, readiness status: C-35/C-36 hold).
- **Agent mode:** one terminal well per target repo, in impacted-file order. Label row above each well: `RepoChip` + `dubinc/dub · 4 files` (`text-meta`). Command: `claude "Implement the verified specification at .claude/specs/{slug}.md. Only change files in dubinc/dub."` Caption once: "Save the spec in each repository, then run its command from that repo's root." `Copy` per well (`aria-label="Copy CLI Command for {repo}"`). **Single-repo issues render exactly today's single well and labels** (no repo suffix), so C-28/C-38 hold. Multi-repo wells keep `data-testid="cli-command"` plus `data-repo`.
- Spec file is one markdown with impacted files grouped under `### {owner/repo}` headings.
- Local Agent Bridge: shown only for single-repo issues (it targets one `TARGET_REPO_DIR`). Multi-repo: caption "The local bridge runs one repository at a time. Use the commands above." Guardrails unchanged.
- **Engineer mode:** one packet (grouped by repo). `Open Pre-Filled GitHub Issue` becomes one link per repo, visible `Open GitHub issue in dub`, `aria-label="Open Pre-Filled GitHub Issue in {repo}"` (single repo: exact current text).

---

## 5. States and edge cases (exact copy)

### 5.1 First sign-in, zero projects (`/projects`)
Main shows one paper card, `max-w-[560px]` centered, sidebar shows the empty "Projects" section with `+` and the Demo section.
```
Create your first project                                   (h1, font-display text-display-sm)
A project groups the repositories one product is built from.
Customer feedback and issues live at the project level.

① Name it      [ e.g. Billing revamp            ] [ Create project ]
② Add repositories           (locked until ①)
③ Add feedback               (locked until ②)
```
`Create project` → creates, navigates to `/projects/{id}`, opens Project settings with focus in search. Steps ② and ③ then live in the checklist below.

### 5.2 Project with repos but no feedback (main, no issue selected)
Rail empty state: icon + "No issues yet" / "Add customer feedback and SignalSpec turns it into prioritized issues." + `Add feedback` (secondary). Detail area shows the **Getting started** checklist (paper): ✓ Project created · ✓/◌ Repositories added (`Add repositories`) · ◌ Repositories indexed (`2 of 3 ready`) · ◌ Feedback added (`Add feedback`, primary — the single primary action). The checklist disappears once a run exists; afterwards the no-selection detail reads "Select an issue to solve it." / "Press 1 / 2 / 3 to re-rank issues by strategy lens."

### 5.3 Repos still indexing / failed
- Detail area status card (replaces today's Stage 0 card), shown while any repo is not `indexed`: title "Indexing repositories", one row per repo with dot/spinner, `SSEProgressRail` for the active repo (repos index one at a time, queued in project order), `Retry` on failed rows.
- `Add feedback` is enabled once **≥1** repo is indexed; the panel then notes "dubinc/api is still indexing — its modules won't be mapped until you re-run." Disabled before that with reason "Index at least one repository first."
- Failed row copy: "Indexing failed — {message}" (`text-danger`, message from SSE `error.message`) + `Retry`.

### 5.4 BYOK key missing
Index/Retry/Add feedback/Solve buttons are replaced by `Configure BYOK Key` (exact existing text; opens the BYOK modal). Repo rows read "Not indexed · Add an API key". Vertex 402 keeps surfacing `Unlock Vertex AI` in the SSE error rail; nothing new.

### 5.5 GitHub problems
| Case | Where | Copy / action |
|---|---|---|
| App sees no repos | Project settings, instead of the lists | "SignalSpec can't see any of your repositories yet." · primary `Choose repositories on GitHub ↗` (`manageInstallUrl`) · secondary `Refresh list` · the public-URL field stays available |
| Repo list failed | same | "Couldn't load your repositories. {message}" + `Retry` |
| Session expired (`401 GITHUB_REAUTH_REQUIRED`/`GITHUB_AUTH_REQUIRED`) | any fetch; full-main card | "Your GitHub session expired." + `Sign in with GitHub` (returnTo current path) |
| OAuth unconfigured | landing (§3.1); signed-out shell card | "GitHub sign-in isn't configured on this server. You can still explore the demo project." + `Explore the demo project` |

### 5.6 Other errors
- Project not found / not yours (404/403): "Project not found" / "It may have been deleted, or it belongs to another account." + `Back to projects`.
- Project list fails: sidebar shows "Couldn't load projects" + `Retry` (ghost) in place of the list.
- Create/rename/delete failure: inline `role="alert"` under the field or in the dialog footer; optimistic changes roll back.
- Loading: sidebar 3 skeleton rows; main uses today's workspace skeleton and `role="status"` "Loading project…".

---

## 6. Interaction details

### 6.1 Keyboard (all guarded like the lens shortcuts: ignored in text inputs/contenteditable and when `[aria-modal="true"]` is open)
| Key | Action | Scope |
|---|---|---|
| `1` `2` `3` | Strategy lens | project pages (existing) |
| `j` / `k` | Next / previous issue (navigates URL, keeps rank order of the active lens) | project pages with issues |
| `[` | Collapse / expand sidebar | app shell |
| `Esc` | Close top overlay (existing stack); cancel inline project create/rename; otherwise return from an issue to the list | — |
| `↵` | Submit inline create / rename | sidebar, dialog |

Show `j`/`k` and `[` as `Kbd` hints in `title` attributes only (no always-on hint chips, per redesign P3).

### 6.2 Focus, live regions, labels
- Navigating to an issue moves focus to its `h1` (`tabIndex={-1}`); to the list moves focus to the selected row's button, or the "Issues" heading.
- Inline create: `+` → input (autofocus, `aria-label="New project name"`); Enter creates, Esc/blur-empty cancels, focus returns to `+`.
- Project settings opens with `data-autofocus` on the repo search field (the name is already set at create time). Closing returns focus to the trigger (`useDialogBehavior`). After delete, focus goes to the next project link, else the "Projects" heading.
- `aria-live="polite"` region in the sidebar announces indexing transitions: "dubinc/api indexed", "dubinc/api indexing failed".
- Landmarks: `<nav aria-label="Projects">` (sidebar), `<main>` (project area), `<section aria-label="Prioritized issues">` (rail; was "Prioritized opportunity queue").
- Suggestions list: `<ul aria-label="Suggested repositories">`; all repos `<ul aria-label="Your repositories">`; in-project `<ul aria-label="Repositories in this project">`.

### 6.3 Repo suggestion scoring (`repoSuggest.ts`, pure)
Tokenize = lowercase, split on non-alphanumerics, drop tokens < 3 chars and stopwords (`the, and, app, web, for, with`). Context: `T` = project-name tokens; `R` = name+topic tokens of repos already in the project; `O` = their owners; `L` = their languages.

```
score = 4·|name ∩ T| + 2·|name ∩ R| + 3·[owner ∈ O] + 2·|topics ∩ (T ∪ R)|
      + min(2, |description ∩ T|) + 1·[language ∈ L]
```
Exclude repos already in the project and archived repos. Keep score ≥ 3, sort score desc → `updatedAt` desc → `fullName` asc, take 5. Reasons = the two largest terms, templates: `Name matches “{token}”`, `Similar to {repo}` (name ∩ R), `Same owner as {owner/repo}`, `Shares topics: {a}, {b}`, `Description mentions “{token}”`, `Also {language}`. Same inputs → same output (unit-tested).

### 6.4 Progress
Indexing uses the existing `POST /api/repos/index` SSE per repo; the sidebar reflects `progress`/`complete`/`error` events from the same stream the status card renders (one client queue in the project layout). Feedback runs and solve streams render exactly as today inside `FeedbackIngestionPanel` and Chapter 2.

### 6.5 Key copy
| Element | Copy |
|---|---|
| Landing primary / secondary | `Sign in with GitHub` / `Explore the demo project` |
| Sidebar section / new | `Projects` / `+` (`aria-label="New project"`), placeholder `New project name` |
| Settings | `Project settings`, `Project name`, `Repositories`, `Suggested for “{name}”`, `All repositories · {n}`, `Add`, `Remove`, `Manage GitHub access`, `Add a public repo by URL`, `Delete project`, `Done`, `Changes save as you go` |
| Header | `{n} repos`, `{n} indexing`, `Add feedback` |
| Rail | `Issues`, `{n} issues`, `No issues yet` |
| Detail | `Issue #{rank} · {lens}`, `Touches`, `Solve this issue`, `{n} files in {m} repos` |
| Statuses (sr-only/hover) | `Indexed`, `Indexing {pct}%`, `Not indexed`, `Indexing failed` |

---

## 7. Data each view needs

| View | Fields | Source (proposed) |
|---|---|---|
| Landing | `authenticated`, `githubUser{login,avatarUrl}`, **`githubOAuthConfigured`** (new) | `GET /api/auth/me` |
| Sidebar | `projects[]{id, name, updatedAt, repos[]{repoFullName, repoSource:'public'\|'oauth', indexStatus:'not_indexed'\|'indexing'\|'indexed'\|'failed', commitSha?, indexError?}}` | `GET /api/projects` |
| Project settings | project `{id,name,repos}`; accessible repos `{id, fullName, ownerLogin, description, topics[], language, private, fork, archived, updatedAt}` + `manageInstallUrl` | `PATCH /api/projects/[id]` `{name}` · `POST`/`DELETE /api/projects/[id]/repos` `{repoFullName \| url}` · `GET /api/repos/private-list` extended with `ownerLogin, topics, language, fork, archived` · `DELETE /api/projects/[id]` |
| Create | `{name}` → `{id}` | `POST /api/projects` (signed-in only; doc at `users/{githubUserId}/projects/{id}`) |
| Project main | today's workspace payload with `repos[]` + `repoGraphs` keyed by `repoFullName` instead of one `repoSnapshotPath`; `activeLens`; latest run; `feedbackBytesUsed` | `GET /api/projects/[id]` (replaces `GET /api/workspaces/[id]`) |
| Issues rail / detail | unchanged cluster/score/solution fields; **`mappedModules` entries as `owner/repo:path`**; **`ImpactedFile.repoFullName`** | run + solution set docs |
| Handoff | files grouped by `repoFullName`; `githubIssueUrl` per repo | derived client-side (pure compiler) |
| Pipelines | `projectId` (+ `repoFullName` for index) in request bodies | `POST /api/repos/index`, `/api/signals/run`, `/api/clusters/[id]/solve`, `PATCH /api/projects/[id]/overrides` |

Constants: `MAX_REPOS_PER_PROJECT = 5`. Path verification checks each `ImpactedFile` against **its own** repo's `canonicalManifest`. Engine purity rules unchanged.

**Test contracts touched (update deliberately):** C-2 region name → `Prioritized issues`; C-4 `{n} clusters` → `{n} issues`; chapter nav label `Opportunity` → `Issue`; `Ingest feedback` → `Add feedback`; workspace tests render `WorkspaceShell` with a mocked `useParams`/router (selection now = URL). All other §5.2 contracts of the redesign spec hold as written.

---

## 8. Not in scope

- Teams, sharing or multiple members per project; org-level projects.
- Per-repo colors, repo icons/avatars, drag-to-reorder projects or repos.
- Cross-project search, issue archiving/status workflow, assigning issues.
- Monorepo sub-path scoping (a repo is always indexed whole).
- Separate feedback per repo; feedback history/versions beyond the latest run.
- Webhooks / auto re-index on push; scheduled re-runs.
- Writing to GitHub (creating GitHub issues/PRs via API) — handoff stays copy/download/pre-filled URL.
- Local Agent Bridge for multi-repo issues.
- Anonymous (signed-out) project creation; new paywalls or billing; dark mode.
- Landing page visual redesign beyond the hero CTA swap (done separately 2026-12-18: product-first landing — `HeroVisual`, `LensDemo`; the pipeline diagram and competitor matrix were removed).
