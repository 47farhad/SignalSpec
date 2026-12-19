# Prioritization UX: Focus, Reasons, Impact Map

_Design spec · 2026-12-19 · Replaces the "Strategy lens" segmented control (`Balanced / Stop Churn / Quick Wins`, `α=…`) in the issue queue._

## 1. Problem

Today the user picks a **lens** (`balanced`, `stop_churn`, `quick_wins`). A lens is a hidden set of scoring weights, and the result is an unexplained number like `4.27`. Users don't think "apply the stop_churn lens". They think "what hurts customers most?" or "what can we ship this week?". The wording "churn" also claims we can predict customer behavior. We can't: we only know what customers wrote.

## 2. Principles

1. **Ask a question the user already has:** "What should we fix first?"
2. **Explain every rank in words** built from the same numbers the formula uses. The number stays available, one click away, as proof of determinism.
3. **Talk about pain, not prediction.** Describe what customers *said* (severity, blocked, friction, requests), never what they *will do*. No "churn", "leaving" or "risk" in user-facing copy.
4. **Show the trade-off visually** with an impact vs effort map, a frame PMs already know.
5. Follow the Paper & Ink rubric ([`WORKSPACE_UI_UX_REDESIGN.md`](WORKSPACE_UI_UX_REDESIGN.md) §1.3): sentences over badges, mono plus `tabular-nums` for numbers, semantic color only, motion only for change, and `prefers-reduced-motion` respected.

## 3. Vocabulary (user-facing)

### 3.1 "Focus" replaces "Strategy lens"

The concept is called **Focus**. The control reads **"Ranked for {Focus label} ▾"**.

| Internal id (unchanged) | Label | Sentence (shown under the control and in the menu) | Weights |
| :-- | :-- | :-- | :-- |
| `balanced` *(default)* | **Best value** | The most customer pain relieved for the effort. | unchanged |
| `stop_churn` | **Biggest pain** | The most severe, most widespread pain points, whatever the effort. | unchanged |
| `quick_wins` | **Quick fixes** | Small, low-risk fixes that still help customers. | unchanged |
| `key_accounts` *(new)* | **Key accounts** | Pain points from your enterprise customers first. | `balanced` type weights, `effortExponent: 0.5`, segment weights `enterprise: 3.0`, `default: 1.0` |

- **Keep the internal id `stop_churn`.** It's persisted on existing projects (`activeLens`) and accepted by three Zod enums. Only the label and description change. Add a one-line code comment in `constants.ts` saying the id is legacy and the user-facing name is "Biggest pain".
- `key_accounts` is the only new id.

### 3.2 Signal type labels (ids unchanged)

| Type id | Label | Tooltip |
| :-- | :-- | :-- |
| `churn_risk` | **Critical** | The customer describes the problem as severe enough to stop using the product. |
| `blocker` | **Blocked** | The customer can't complete a task. |
| `workflow_friction` | **Friction** | The task works but is slow or painful. |
| `feature_request` | **Request** | The customer asks for something new. |

The single source of truth is `SIGNAL_TYPE_META` in `src/components/dashboard/signalTypes.ts` (add a `description` field). `CitationChip.tsx` (`TYPE_LABELS`), `EvidenceDrawer.tsx` (type select options) and `AhaSummary.tsx` must import labels from it instead of keeping their own copies. LLM prompts, type ids and colors are unchanged.

## 4. Contract changes (deliberate; update tests and MASTER_PLAN §6)

1. `src/types/signalspec.ts`
   - `StrategyLens = "balanced" | "stop_churn" | "quick_wins" | "key_accounts"`.
   - `StrategyLensConfig`: add `readonly segmentWeights?: Readonly<Record<SignalSegment, number>>` (when absent, the global `SEGMENT_WEIGHTS` apply). Add a `readonly sentence: string` only if needed; otherwise reuse `description` for the sentence.
   - `ClusterScoreResult`: add
     - `accountsBySeverity: Record<SignalType, number>`: each deduplicated account (same author bucketing as scoring) counted **once** under its most severe type, using the **fixed** order `churn_risk > blocker > workflow_friction > feature_request`. This is not lens-dependent, so counts don't jump when the focus changes.
     - `enterpriseAccountCount: number`: deduplicated accounts with any `enterprise` signal in the cluster.
2. `src/lib/constants.ts`: new labels and descriptions per §3.1, the `key_accounts` config, and `STRATEGY_LENS_ORDER = ["balanced", "stop_churn", "quick_wins", "key_accounts"]`.
3. `src/lib/engine/scorer.ts`: in `scoreCluster`, use `lensConfig.segmentWeights ?? SEGMENT_WEIGHTS` and fill the two new fields. The formula and sort order are otherwise unchanged. It stays pure.
4. Zod enums in `src/app/api/projects/route.ts`, `src/app/api/workspaces/route.ts` and `src/app/api/workspaces/[id]/overrides/route.ts`: add `"key_accounts"`. Prefer `z.enum(STRATEGY_LENS_ORDER as [StrategyLens, ...StrategyLens[]])` only if it's a trivial change; otherwise add the literal.
5. Any test fixture that builds a `ClusterScoreResult` by hand needs the two new fields.
6. `docs/MASTER_PLAN.md` §6 Stage 3 lens table: add the `key_accounts` row and per-lens segment weights, and note the user-facing names.

## 5. Queue header: the Focus control

Replaces `<StrategyLensSwitcher>` in `OpportunityQueuePane` (the component file can be rewritten in place and keep its name and export).

```
Issues  6 issues                         [ List | Map ]
Ranked for  Best value ▾
The most customer pain relieved for the effort.
```

- **"Ranked for"** is meta text in `fg-subtle`. **"Best value ▾"** is a quiet text button (`fg`, medium weight, chevron) that opens a small popover menu (`role="menu"` with `menuitemradio`, or a listbox) with the four focuses. Each item shows its label (medium) and sentence (meta, `fg-subtle`), the active one has a check, and the shortcut digit `1`–`4` is shown as `<Kbd>` on the right.
- Keyboard shortcuts `1`–`4` keep working (same guards as today: not while typing, not when a modal is open). Esc and clicking outside close the menu, and focus returns to the trigger.
- The sentence line below stays `aria-live="polite"`.
- The choice still persists per project through the existing `activeLens` override path. No new API.
- **Remove** the `α=` hint from the UI completely. Exponents only appear in the "How it's ranked" popover (§6.3).
- Accessible name for the trigger: `Ranking focus: Best value`.

## 6. Queue rows: reasons instead of scores

### 6.1 Row layout

```
#1  Invite links expire before teammates can join        ↑2
    14 customers · 5 critical · 2 enterprise · likely small fix
    [S-02] [S-07] [S-11] +4                     Edit / Override
```

- **Reason line** (replaces `9 accts · Est. E0 2.4 · capability` and the right-aligned `4.27`):
  1. `{n} customer(s)`: `effectiveAccountCount`.
  2. Up to **two** severity parts, most severe first, only when non-zero: `{n} critical`, `{n} blocked`, `{n} with friction`, `{n} request(s)`. Use `accountsBySeverity`.
  3. `{n} enterprise` when `enterpriseAccountCount > 0`.
  4. Fix size from `effort.score`: `≤ 1.5` small, `≤ 2.5` medium, `≤ 3.5` large, otherwise major. Estimated (`stage: "provisional"`) shows **"likely {size} fix"**. Verified shows **"{size} fix"** in `text-success` with a small check icon and the title "Checked against the files this fix touches".
  - Keep the existing extras after the reason: `+N signals` (since last visit, `text-info`), the repo chip, and **Tension** (warning). Drop the capability label from the row; it stays in the issue detail.
- Counts use `tabular-nums`. Separators are ` · `. It's all one meta-text sentence (no pills), wrapping to two lines in the 340px rail if needed.
- Put the reason and fix-size wording in **one pure helper**, e.g. `src/components/workspace/rankReason.ts` exporting `fixSizeLabel(effort)`, `describeCluster(score)` and `rankMoveReason(...)` (§8), with unit tests.

### 6.2 Remove the raw score from the row
Remove the right-aligned score and the `priority` column header above the list.

### 6.3 "How it's ranked" popover
The rank number (`#1`) becomes a small button with the title "How is this ranked?". Clicking or pressing Enter opens a popover:

```
Why #1 for Best value
Customer pain   14 customers → 31.5
                 5 critical × 3.0 · 4 blocked × 2.5 · …
                 2 enterprise × 1.5
Fix size        2.0  likely small fix
                 3 files · touches database (+1.5)
Score           31.5 ÷ 2.0^0.5 = 22.27
```

- All numbers are `font-mono tabular-nums`, labels are Inter meta. Use the current lens config, the score fields and the `effort` breakdown (`uniqueModuleCount`, `touchesSchemaOrDb`, `touchesAuthOrBilling`, `spansFrontendAndBackend`). When `effortExponent` is 0, write "Effort not counted for Biggest pain".
- It's deterministic, so the line items must reproduce `priorityScore` to 2 decimals.
- Esc or clicking outside closes it, and focus returns to the trigger.

## 7. Map view (impact vs effort)

A **List | Map** `SegmentedControl` (`size="sm"`, `aria-label="Issue view"`) in the queue header. List is the default. Remember the choice per tab in component state only (no storage). Disable Map when there are fewer than 2 issues.

- **The chart**: a responsive inline SVG, full rail width, square aspect (min 280px). New component `src/components/workspace/ImpactMap.tsx`.
  - **x = fix size** (`effort.score`, domain fixed at 1 to 5, left is small). Axis caption: "Smaller fix → Larger fix".
  - **y = customer pain** (`weightedImpactSum` under the current focus, domain 0 to max × 1.1). Axis caption: "More customer pain ↑".
  - **Quadrants**: split at x = 2.5 and y = half of the y-domain. Hairline dividers in `line`, and corner labels in `text-2xs fg-faint`:
    - top-left **Quick wins**, top-right **Big bets**, bottom-left **Fill-ins**, bottom-right **Not worth it yet**.
  - **Dots**: one per issue. Radius 6–12px scaled by `sqrt(effectiveAccountCount)`. Verified effort is a solid dot and estimated is a hollow ring (2px stroke), with a two-item legend under the chart: "● checked against code ○ estimated". Default color `fg-muted`, the **top 3 under the current focus** in ink `fg`, and the selected issue in `info` with a soft halo. The rank number sits beside the dot in mono `text-2xs`.
  - If two dots land within 10px, nudge them apart deterministically (by rank order) so both stay clickable.
- **Interaction**: each dot is a `<button>`-equivalent (focusable SVG `g` with `role="button"`, `tabindex=0`, `aria-label="#1 {title}: {reason line}"`) in rank order. Hover or focus shows a tooltip card with the title and reason line. Click or Enter selects the issue (same handler as the row).
- **Motion**: dots glide (`transform` transition, 360ms, `cubic-bezier(0.2,0.8,0.2,1)`) when the focus changes (pain and ranks move) and when an issue's effort becomes verified after solving (x moves to its true position). Respect reduced motion.
- **Honest note**: "Quick fixes" changes only how much effort counts, so dots don't move under it. The top-3 emphasis and the rank numbers change instead. That's intended.

## 8. Focus change: explain the reordering

The FLIP reorder and `RankDelta` badges already exist. Add a short reason next to the delta badge, **only when the rank changed because of a focus change** (not overrides), visible for the same 2.8s window, in `text-2xs fg-subtle`, and included in the badge's `aria-label`.

`rankMoveReason(prevLens, nextLens, score, delta)`, deterministic:

| Next focus | Moved up | Moved down |
| :-- | :-- | :-- |
| Biggest pain | "{n} critical/blocked count more" (`n` = critical + blocked accounts; if 0, "effort no longer counts") | "effort no longer counts" |
| Quick fixes | "small fix counts more" | "larger fix counts against it" |
| Key accounts | "{n} enterprise count double" (if `enterpriseAccountCount > 0`) | "no enterprise customers" |
| Best value | "balanced pain and effort" | "balanced pain and effort" |

Return `null` when no rule fits, and show only the badge.

## 9. Landing page demo

`src/components/landing/LensDemo.tsx` currently uses `growth / retention / quick`. Switch it to the same vocabulary: segments **Best value / Biggest pain / Quick fixes** (three are enough there), heading/aria **"What should we fix first?"**. Keep its fake data and animation.

## 10. Copy sweep

Remove remaining user-facing "churn" wording in components (labels, tooltips, descriptions, `PriorityScore` title text "lens" → "focus"). Don't change type ids, LLM prompts, sandbox fixture *customer text*, or tests' internal ids.

## 11. Out of scope

- Dashboard cards (`FixNextCard`, `ProjectCard`) keep their current data. They only pick up the new type labels through `SIGNAL_TYPE_META`.
- No new API, no storage, no new dependencies (hand-rolled SVG, no chart library).
- Since-last-visit rank movement stays measured on `balanced`.

## 12. Acceptance checklist

- [ ] No `α=`, `lens`, `Stop Churn` or `churn` visible anywhere in the workspace UI.
- [ ] The Focus menu works by mouse, keyboard (`1`–`4`, arrows, Esc) and screen reader; the choice persists per project.
- [ ] Each row's reason line is correct for fixtures; there's no raw score on the row; the "How it's ranked" popover reproduces `priorityScore` to 2 decimals.
- [ ] `key_accounts` ranks enterprise-heavy issues higher (scorer test).
- [ ] The map renders the demo project (`demo-dub`) with quadrants, legend and correct dot styles, dots select issues, and motion respects reduced motion.
- [ ] Focus change shows delta plus reason for about 2.8s.
- [ ] Full gate passes: `npm run lint && npx tsc --noEmit && npm test && npm run build`.
