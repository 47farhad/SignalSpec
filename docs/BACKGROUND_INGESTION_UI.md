# Background ingestion UI: saved keys, background status, "since your last visit"

_Design spec · 2026-12-18 · Extends [`PROJECTS_UI_UX.md`](PROJECTS_UI_UX.md) (same routes, sidebar, project header, issues rail). Visual system unchanged: "Paper & Ink" ([`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md)): semantic color only, mono for ids/keys/scores/counts, `tabular-nums`. Mock Vertex checkout: [`VERTEX_PAYMENT_PLAN.md`](VERTEX_PAYMENT_PLAN.md)._

> **Status:** design only. No `src/` file changed. Field and endpoint names in §7 are what the UI needs; the backend owner finalizes them.
>
> **Rule change to make deliberately:** AGENTS.md says "BYOK keys only in `sessionStorage`". The browser rule stays (keys never touch `localStorage`/cookies). The one exception is a key the signed-in user explicitly saves to their account: encrypted at rest server-side, never returned to the client, never logged. Update AGENTS.md and `complianceAudit.test.ts` together with the implementation.

---

## 1. Principles

1. **Feedback in, issues out — no button.** "Add feedback" now only *stores* feedback (no model needed). Turning it into issues happens on a schedule. "Process now" exists for the impatient, not as the main path.
2. **One quiet status, one place to fix it.** Each project shows a single status phrase in its header and at most one glyph in the sidebar. Words appear only on hover/focus or when the user must act. Every problem state links to the one dialog that fixes it (the key dialog).
3. **Privacy by default.** Keys stay session-only unless the user picks "Save to my account". Saving is a visible, reversible choice with plain copy.
4. **Show change, not history.** "Since your last visit" is one dismissible line plus markers on the rows that changed. No activity feed.
5. **Reuse.** `BYOKSettingsModal`, `MockCheckoutPanel`, `FeedbackIngestionPanel`, `FeedbackSourcesTab`, `ModalShell`, `Badge`, `Button`, native `<details>` popovers (as in the sidebar account menu). No new dependencies.

Model priority for **background** runs (per account): saved key → Vertex AI (if entitled) → none (items wait). For **interactive** runs ("Process now", Solve, indexing): session key → saved key → Vertex. Users never choose an order; the UI just says which one is used.

---

## 2. Key settings (`BYOKSettingsModal` evolution)

```
Bring your own key                                                        ×
Powers indexing, extraction, solving and background processing.

Provider  [ Anthropic | Gemini | OpenAI | Vertex AI ]
Fast · claude-haiku-…      Deep · claude-sonnet-…

Saved to your account                                  ← only when a saved key exists
╭ sunken ──────────────────────────────────────────────────────────────╮
│ ● Anthropic  sk-ant-…a1b2                                             │
│   Saved 2026-12-02 · last used 4 min ago            Replace   Delete  │
╰──────────────────────────────────────────────────────────────────────╯

API key
[ ••••••••••••••••••••••••                                         👁 ]

Keep this key
 ( ) This tab only
     Sent with each request and cleared when you close this tab.
 (•) Save to my account for background processing
     Encrypted at rest and used only to process your projects' feedback
     while you're away. Never shown again. Delete it any time.

▸ Advanced: models & reviewer passcode
[ claude.ai note — unchanged ]
🔒 Encrypted on our server · never shown again or logged      ← line follows the choice
──────────────────────────────────────────────────────────────────────────
Clear Session Key                               Cancel   [ Save to account ]
```

- **Choice:** native radio group `<fieldset><legend>Keep this key</legend>`. Default `This tab only`; `Replace` pre-selects `Save to my account` and focuses the key field. Footer primary label follows the choice: `Save to session` (unchanged text, keeps tests) / `Save to account`. Lock line: session → existing "Stored in this browser tab's sessionStorage only · never persisted or logged"; account → "Encrypted on our server · never shown again or logged".
- **One saved key per account.** Saving a key for another provider shows a quiet note above the footer: "Replaces your saved Anthropic key." The server makes one cheap test call before saving; on failure nothing is saved: "That key was rejected by Anthropic. Check it and try again." (`role="alert"`, `text-danger`).
- **Saved-key card** (`SavedKeyCard`, sunken well, no nested borders): provider dot (`bg-success-solid`, or `bg-danger-solid` when `status: 'invalid'`), provider label, `MonoText` `{prefix}…{last4}`, meta `Saved {YYYY-MM-DD} · last used {relative}` (`never used` if null). The full key is never sent back to the browser. Invalid state adds `text-danger` line "Rejected on {date}. Background processing is paused." and `Replace` becomes primary.
- **Delete** turns the card into an inline confirm (no stacked modal): "Delete your saved key? Background processing stops in {n} projects{ unless Vertex AI is unlocked}." `Cancel` / `Delete key` (danger). After delete: toast "Saved key deleted." Focus returns to `Replace`'s slot (the key input).
- **Vertex tab:** `MockCheckoutPanel` unchanged, except the entitled row now reads `● Vertex AI unlocked · expires 2027-01-17 · saved to your account` and one meta line: "Used for background processing when you have no saved key." (with a saved key: "Your saved Anthropic key is used first."). Expired: amber note "Vertex AI access expired on {date}." above the card fields; `Pay (test mode)` renews.
- **Signed out:** no radio group, no saved-key card. One meta line under the key field: "Sign in to save a key for background processing." (link → `/api/auth/github/login?returnTo=<current path>`). Vertex checkout stays cookie-only as today, with "Sign in to use Vertex AI for background processing."
- **Sidebar footer key button** (existing): `● Anthropic` (session), `● Anthropic · saved` (saved key, no session key), `● Vertex AI`, `● Add key` (warning dot). `● Key rejected` with danger dot when the saved key is invalid.

---

## 3. Background status per project

### 3.1 Placement
```
Billing revamp  ⎇ 3 repos  ● Updated 4 min ago       24 signals · 12 accounts    Add feedback 12   Evidence 24
                           └ BackgroundStatus (left group, after repo count / "1 indexing")

Sidebar:  ▾ Billing revamp          ●  ⚙        ← ProjectRow: one glyph max, right of the name
```

### 3.2 States (header phrase · sidebar glyph · tone)

| State | Header (`text-meta`) | Sidebar glyph | Popover detail line | Fix action |
|---|---|---|---|---|
| On, caught up | `● Updated 4 min ago` (success dot, `fg-subtle` text) | none | "On · via your saved Anthropic key …a1b2" / "On · via Vertex AI" | — |
| On, items queued | `● 3 queued` | none | "Next check ~14:17." | `Process now` |
| Processing now | `⟳ Processing 38 items` (`text-info`, 12px spinner) | 12px spinner | "Started 14:02." | — |
| Rebuilding | `⟳ Rebuilding issues 40%` | 12px spinner | "Your current issues stay visible until it finishes." | — |
| No model, items waiting | `● 12 waiting` (warning dot, `text-warning`) | `12` mono 2xs in `bg-warning-bg text-warning` pill | "Background processing is off. Save a key or unlock Vertex AI to process new feedback automatically." | `Set up` (opens key dialog) · `Process now` (session key) |
| No model, nothing waiting | `Background off` (`fg-subtle`, no dot) | none | same as above | `Set up` |
| Key rejected | `● Processing paused` (danger dot, `text-danger`) | danger dot | "Your saved Anthropic key was rejected on 2026-12-17. 12 items are waiting." | `Replace key` |
| Vertex expired | `● Processing paused` | danger dot | "Vertex AI access expired on 2027-01-17. 12 items are waiting." | `Renew Vertex AI` |
| Rate-limited / provider error (transient) | `● Retrying at 14:30` (warning dot) | none | "Anthropic is rate-limiting requests. We'll retry automatically." | `Process now` |
| New changes, unseen | (no header change; §4 bar shows them) | `info-solid` 6px dot | — | — |

Sidebar priority when several apply: danger dot → spinner → waiting pill → unseen dot. Healthy projects show nothing. Each glyph has `sr-only` text ("processing paused", "processing", "12 items waiting", "new changes") and `title`.

### 3.3 Status popover (`BackgroundStatus`, native `<details>`)
```
╭ paper, shadow-overlay, w-[300px] ─────────────────────╮
│ Background processing                                  │
│ On · via your saved Anthropic key …a1b2                │
│ Checks for new feedback every 15 min.                  │
│ Last processed   14:02 · 38 items                      │  ← labels fg-subtle, values mono tabular-nums
│ Next check       ~14:17                                │
│ Waiting          3 items                               │
│ [ Process now ]                       Manage key →     │
╰────────────────────────────────────────────────────────╯
```
- Paused/off states replace the rows' first line with the detail copy from §3.2 (`text-danger` / `text-fg-muted`) and make the fix action the single primary button.
- `Process now` runs `POST …/process` (SSE) with the interactive priority; progress renders in the existing `SSEProgressRail` inside the popover. Disabled while processing: "Already processing (started 14:02)."
- Times: local `HH:MM` today, `MMM D` otherwise; full ISO in `title`.

---

## 4. "Since your last visit"

```
Issues                                                       6 issues
╭ info-bg, rounded-xl, px-3 py-2 ───────────────────────────────────╮
│ Since Tue 14:02 · 14 new signals · 2 new issues · #3 moved up   × │
╰───────────────────────────────────────────────────────────────────╯
[ Balanced | Stop Churn | Quick Wins ]

#1  Invoice export times out on large teams                    ↑2   ← existing rank delta, now = since last visit
    9 accts · +4 signals · Est. E0 2.4 · dub +1             1.84
#4  Invites silently fail for SSO teams                       New   ← Badge tone="info"
    5 accts · Bug in flow · api                             1.12
```
- **`SinceLastVisitBar`** (new, in the issues rail under the header, above the lens). Parts joined by ` · `, numbers `font-mono tabular-nums`, only non-zero parts shown, max 3 parts + `+{n} more` (title lists the rest). "#3 moved up" names a single mover; several → "3 issues moved up". Each part is a button that selects the first matching issue. Hidden when everything is zero.
- **Row markers:** new issue → `New` badge (info; the row's only pill besides an existing state pill, P3). Moved → the existing `↑N`/`↓N` delta, computed against the rank at last visit (not last run). Grown → `+N signals` in the meta line (`text-info`, after accounts, never first). Opening an issue clears its own marker for this visit.
- **Dismiss** (`×`, `aria-label="Dismiss changes since your last visit"`): hides the bar and all markers and advances `lastSeenAt` to now (`POST …/seen`). Changes processed later reappear as a fresh bar.
- **"Last visit" definition:** server-side per user per project (`users/{githubUserId}/projects/{id}.lastSeenAt`, no browser storage). On open, the server computes the summary against `lastSeenAt`, then moves `lastSeenAt` to now **only if the previous open was more than 30 min ago** (so refreshes and quick tab switches don't wipe the summary). First visit ever: no bar.
- **Live during a visit:** when a background run completes while the project is open, rows re-rank with the existing FLIP animation, new markers appear, and the bar updates (or appears) with the new totals. Announced once via the existing polite live region: "Feedback processed: 6 new signals, 1 new issue."

---

## 5. Feedback panel (`FeedbackIngestionPanel`)

```
Add feedback                                                              ×
Feedback is stored in this project and turned into issues automatically.
╭ sunken ───────────────────────────────────────────────────────────────╮
│ ● 12 waiting · processed automatically every 15 min via Anthropic …a1b2│  ← BackgroundStatus, inline variant
╰───────────────────────────────────────────────────────────────────────╯
[ Sources 12 | Paste | Upload CSV ]
  Sources tab: Connected sources · Webhook · "Waiting to be processed · 12"  (was "Workspace inbox · 12 unread")
  Paste / CSV: unchanged composer + "This batch" gauge (per-submission cap)

Stored feedback   1,284 items · kept 90 days              Rebuild issues
──────────────────────────────────────────────────────────────────────────
                                   [ Process now ]   [ Add to project ]
```
- **Add to project** (primary, replaces `Add feedback` as the submit label) stores paste/CSV rows as pending items. No model required, so it is enabled without a key. Success: composer clears, toast "Added 8 items. They'll be processed within 15 min." (no model: "Added 8 items. They'll wait until background processing is set up."). On the Sources tab it is hidden (synced/webhook items are already stored).
- **Process now** (secondary): processes all waiting items with the interactive priority; progress in the existing `progressRail`. With no model at all it becomes the existing `Configure BYOK Key` button (contract kept). Disabled with reason when nothing is waiting: "Nothing waiting."
- **Remove** the "Project feedback X KB of 150 KB" gauge and "Oldest feedback will drop off" note; replaced by the **Stored feedback** row (`MonoText` counts) with `title="Items older than 90 days are deleted automatically."`. Keep the per-batch gauge and over-limit copy.
- **Rebuild issues** (ghost) → `ModalShell` confirm:
  - Title "Rebuild all issues?"
  - Body "SignalSpec re-groups all 1,284 stored items from scratch and recomputes scores. Your manual merges and splits are kept. Issue numbers may change. Your current issues stay visible until it finishes."
  - `Cancel` / `Rebuild issues` (primary). Disabled with "Needs a saved key, Vertex AI or a session key." when no model; disabled "Already rebuilding." while one runs.
- Existing notices kept: demo info box, "{repo} is not indexed yet…" (copy now ends "…won't be mapped until the next run.").

---

## 6. Empty and edge states (exact copy)

| Case | Where | Copy / action |
|---|---|---|
| First project, no model | Getting-started checklist (`ProjectSetupCard`) gets an optional 4th step | ◌ **Turn on background processing** — "Save a key or unlock Vertex AI so new feedback becomes issues while you're away." `Set up`. Step shows ✓ "On · via {source}" once configured. Not blocking. |
| Feedback added, no model | Header + sidebar | `● 12 waiting` / `12` pill (§3.2). Rail empty state: "12 items waiting to be processed." + `Set up background processing` (primary) + `Process now` (ghost, session key) |
| Key invalid | Header, sidebar, key dialog card, sidebar key button | §3.2 "Processing paused" row; card "Rejected on {date}. Background processing is paused."; fix `Replace key` |
| Key deleted, Vertex entitled | silent switch | Status detail updates to "On · via Vertex AI"; no toast beyond "Saved key deleted." |
| Vertex expired | Header, sidebar, `MockCheckoutPanel` | §3.2 row; fix `Renew Vertex AI` opens the dialog on the Vertex tab |
| Processing failed for some items | Popover | "3 items couldn't be processed and were set aside. Only waiting items are processed." (`text-warning`) |
| Repo not indexed yet | Popover meta | "Modules in dubinc/api won't be mapped until it's indexed." |
| Rebuild done | toast | "Issues rebuilt. 7 issues · your merges and splits were kept." |
| Signed out on a project | unchanged sign-in card (PROJECTS §2) | — |
| **Demo project** | everywhere | Read-only snapshot: header `● Updated 12 min ago` with popover "Demo · shows how background processing looks. Your projects process feedback every 15 min."; bar "Since Mon 09:00 · 9 new signals · 1 new issue · #2 moved up" with sample markers; `×` hides it for the session only (no server write). `Add to project`, `Process now`, `Rebuild issues` disabled with `title="The demo project is read-only."` |

---

## 7. Data each view needs

| View | Fields | Source (proposed) |
|---|---|---|
| Key dialog / sidebar key button | account `savedKey: { provider: 'anthropic'\|'google'\|'openai', keyPrefix, last4, savedAt, lastUsedAt \| null, status: 'ok'\|'invalid', invalidAt? } \| null`; `vertex: { entitled, expiresAt? }` (account-backed when signed in, cookie when signed out); `projectsUsingKey: number` | `GET`/`PUT`/`DELETE /api/account/llm-key` (PUT validates with one test call; never returns the key) · `GET /api/billing/entitlement` |
| Header status, popover, sidebar glyph | per project `background: { processingMode: 'saved_key'\|'vertex'\|'none', state: 'idle'\|'processing'\|'rebuilding'\|'paused'\|'retrying', pendingCount, lastProcessedAt \| null, lastProcessedCount, nextRunAt \| null, retryAt?, rebuildProgress?, failedItemCount, lastError?: { code: 'KEY_INVALID'\|'VERTEX_EXPIRED'\|'RATE_LIMITED'\|'PROVIDER_ERROR', message, at } }` | in `GET /api/projects` (sidebar) and `GET /api/projects/[id]`; refreshed by polling every 60 s while the tab is visible |
| Since-last-visit bar + markers | `sinceLastVisit: { since, newSignals, newIssueIds[], movedIssues[{ id, fromRank, toRank }], grownIssues[{ id, addedSignals }] } \| null` | `GET /api/projects/[id]`; `POST /api/projects/[id]/seen` on dismiss |
| Feedback panel | `pendingCount`, `storedCount`, `retentionDays`, pending items (Sources tab list) | `POST /api/projects/[id]/feedback` (store only) · `POST …/process` (SSE) · `POST …/rebuild` |
| Checklist | `background.processingMode` | as above |

Constants (`src/lib/constants.ts`): `BACKGROUND_PROCESS_INTERVAL_MIN = 15`, `FEEDBACK_RETENTION_DAYS = 90`, `SINCE_LAST_VISIT_GRACE_MIN = 30`.

---

## 8. Component inventory

| Kind | File | Change |
|---|---|---|
| Adapted | `modals/BYOKSettingsModal.tsx` | "Keep this key" radio group, `SavedKeyCard`, footer label by choice, signed-out line, replace note |
| Adapted | `modals/MockCheckoutPanel.tsx` | Entitled row "· saved to your account", background meta line, expired note |
| Adapted | `workspace/FeedbackIngestionPanel.tsx` | Description, inline status, `Add to project` / `Process now`, Stored feedback row + Rebuild confirm, drop corpus gauge |
| Adapted | `workspace/FeedbackSourcesTab.tsx` | "Workspace inbox · N unread" → "Waiting to be processed · N"; empty copy "Nothing waiting. New feedback from connected sources and webhooks lands here." |
| Adapted | `workspace/WorkspaceShell.tsx` | Mount `BackgroundStatus` in header; header `Add feedback` count = `pendingCount` |
| Adapted | `workspace/OpportunityQueuePane.tsx` | Mount `SinceLastVisitBar`; `New` badge, `+N signals`, rank delta vs last visit |
| Adapted | `projects/ProjectsSidebar.tsx` | One status glyph per project row; key button labels |
| Adapted | `projects/ProjectSetupCard.tsx` | Optional "Turn on background processing" step |
| New | `projects/BackgroundStatus.tsx` | Header phrase + `<details>` popover; `variant="inline"` for the feedback panel (S) |
| New | `workspace/SinceLastVisitBar.tsx` | The dismissible summary line (XS) |
| New | `modals/SavedKeyCard.tsx` | Saved-key metadata, Replace, inline Delete confirm (S) |
| Reused | `ui/ModalShell`, `ui/Badge`, `ui/Button`, `ui/MonoText`, `workspace/SSEProgressRail`, toast in `WorkspaceShell` | — |

---

## 9. Keyboard and accessibility

- Status trigger: `<summary>` with `aria-label="Background processing: {header phrase}"`; popover content is a labelled region; `Esc` closes and returns focus to the summary (existing overlay stack rule).
- Radio group uses native inputs; descriptions linked with `aria-describedby`. Saved-key Delete confirm moves focus to `Cancel`; on delete, focus goes to the key input.
- Sidebar glyphs carry `sr-only` text (§3.2); the waiting pill reads "12 items waiting".
- Row markers: `New` badge has `sr-only` "New since your last visit"; deltas `aria-label="Moved up 2 since your last visit"`; `+4 signals` gets `sr-only` "since your last visit".
- Bar parts are buttons ("Show new issue #4"). Bar is a `<section aria-label="Since your last visit">`, not a live region; only run completions *during* a visit are announced (polite).
- Status changes that need action (paused) are announced once: "Background processing paused for Billing revamp."
- No new shortcuts. All colors from the semantic tokens; every state also has text or `sr-only` text (never color alone).

---

## 10. Not in scope

- Choosing a schedule interval, per-project models, or multiple saved keys per account.
- Email/push notifications or digests; an activity log/history view.
- Real connectors beyond today's sandbox adapters; webhook auth UI changes.
- Editing or deleting individual stored feedback items; retention settings (fixed 90 days).
- Showing saved keys in full, key rotation reminders, team-shared keys.
- Undo for rebuilds; manual merge/split UI (only their preservation is promised).
- Real payments; anonymous background processing; dark mode.
