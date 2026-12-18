# Workspace UI/UX Redesign: "Paper & Ink"

_Design spec · 2026-12-17 · Scope: `/workspace/[id]`, its drawers, panels and modals, and the shared design system (`tailwind.config.ts`, `globals.css`, `layout.tsx`, `src/components/ui/*`). The landing page gets its own pass later (see §5.4 for the interim effect on it)._

> **Status:** design only. No `src/` file has been changed. Section 5 is the implementation plan and the list of test contracts that must survive.
>
> **Hard constraints (unchanged):** no edits to `src/types/signalspec.ts` or `src/lib/engine/*`; no new backend APIs; `complianceAudit.test.ts` rules stay intact (no `localStorage`, no `console.*`, no Stripe/billing SDKs, BYOK only in `sessionStorage`); every ARIA label, role, `data-*` hook and test id listed in §5.2 is kept.

---

## 1. Design vision and aesthetic direction

### 1.1 The problem, stated precisely

The current workspace has three problems on top of each other:

1. **Every layer has a border.** Page → pane → card → badge → chip each draws a 1px box, so the eye never finds a resting place. Dark zinc makes this worse: on `#09090B`, hairlines and tints all sit in the same narrow luminance band.
2. **Every fact is shown at once, with equal weight.** One queue card carries `#rank`, `P 1.84`, `Est. E0 2.4`, `9 accts`, a capability badge, a contradiction badge, five chips and an override button. The detail header repeats most of that and adds `CL-03` and `fp 3a9c…`. Formulas (`Σ(w_type·w_seg)/E^α`, `α=0.5`) sit in the main reading path.
3. **No path through the page.** Stages 4, 5 and the handoff are stacked boxes of the same visual weight. Nothing tells a founder "you are here, next do this".

### 1.2 Direction: an editorial decision document on warm paper

SignalSpec's output is a **document**: a decision, its evidence, and an executable spec. The workspace should look like a well-set technical document that you edit, not a monitoring dashboard.

- **Warm alabaster canvas, white paper sheets.** The canvas (`#F7F6F3`) is the desk. Only content that *is* a document (the selected opportunity, the spec, the handoff) sits on white paper with a soft shadow. The queue sits directly on the canvas with no card chrome until you hover or select a row.
- **Deep ink type.** Body text is near-black warm ink (`#1C1B19`). Hierarchy comes from size, weight and a serif display face, not from boxes or color.
- **One serif voice for meaning.** Newsreader (an optical-size serif) is used *only* for the opportunity title, spec section headings, and verbatim customer quotes. This tells the reader: "this is what customers said / what we decided." Everything functional stays in Inter, and machine facts stay in JetBrains Mono.
- **Color only carries meaning.** Ink-blue = selection and citations. Emerald = verified and ready. Amber = needs a decision, risk, contradiction. Rose = churn and errors. There is no decorative color, no gradients and no glow.
- **Progressive disclosure.** The default view answers "what and why" in plain language. Scores, formulas, hashes, ids and override tools stay one hover, toggle or drawer away. They are never deleted, because the product's core claim is determinism and proof.

### 1.3 Visual principles (use these to judge implementation)

| # | Principle | Test while implementing |
|---|---|---|
| P1 | **One container per idea.** A box may contain text, rows, or *one* inner well (code, transcript), but never another bordered card. | Count nested borders. More than 2 levels means remove one. |
| P2 | **Whitespace before lines.** Separate sections with spacing (24–48px) first. Use a hairline only when spacing alone is ambiguous. | Can you delete the divider and still read the structure? Then delete it. |
| P3 | **Sentences over badges.** `9 accounts · Missing capability · Est. effort 2.4` in quiet meta text beats four pills. Use a pill only for a *state* (Verified, Needs decision, Coming Soon). | No more than 2 pills visible per row. |
| P4 | **Numbers are mono and tabular, but quiet.** Scores, %, counts, paths and ids use `font-mono tabular-nums`, set in `fg-muted` unless they are the focal number. | Only one big number per view: the readiness %. |
| P5 | **One primary action per chapter.** Each chapter has exactly one ink-filled primary button. | Count `variant="primary"` per chapter. |
| P6 | **Motion proves determinism.** Animate only what changed: queue reorder (FLIP), readiness fill, patched-line flash, citation flash. No ambient animation. | Respect `prefers-reduced-motion` (already global). |

---

## 2. Design system and token specification

### 2.1 Strategy: keep token names, change values, add semantic tones

Today's components use semantic token names (`canvas`, `surface`, `line`, `fg-muted`…). **Keep every existing name** so that most class strings keep working after the value flip. Then add:

- `surface-sunken` (wells: code, transcript, CLI)
- `fg-faint` (decorative only, never body text)
- four semantic tone groups: `info`, `success`, `warning`, `danger`, each with `DEFAULT` (text/icon), `bg` (tint), `line` (border) and `solid` (filled marks)
- `scrim`, a `display` font family, and a light shadow scale

All colors are **hex**, so Tailwind opacity modifiers (`bg-fg/90`, `border-info/40`) work. The old `line` was `rgba(...)`, which blocks the modifiers.

### 2.2 Color tokens and contrast

Contrast ratios are WCAG 2.x, calculated against **paper `#FFFFFF`** and **canvas `#F7F6F3`**.

| Token | Hex | Role | vs paper | vs canvas |
|---|---|---|---|---|
| `canvas` | `#F7F6F3` | App background (the "desk") | n/a | n/a |
| `surface` | `#FFFFFF` | Paper: document sheets, drawers, modals, selected queue row | n/a | n/a |
| `surface-raised` | `#FBFAF8` | Subtle fill *inside* paper (table header, hovered option) | n/a | n/a |
| `surface-hover` | `#F1F0EC` | Hover fill for rows/ghost buttons; selected segment track | n/a | n/a |
| `surface-sunken` | `#F4F3EF` | Wells: CLI block, transcript, spec preview, inputs on canvas | n/a | n/a |
| `line` | `#E8E6E1` | Default hairline | n/a | n/a |
| `line-strong` | `#D6D3CC` | Hover/active borders, input borders | n/a | n/a |
| `fg` | `#1C1B19` | Ink: titles, body, primary button fill | **17.2:1** | 16.0:1 |
| `fg-muted` | `#57534E` | Secondary prose, meta | **7.6:1** | 7.1:1 |
| `fg-subtle` | `#6F6A64` | Tertiary text, captions, labels (smallest permitted text tone) | **5.4:1** | 4.95:1 |
| `fg-faint` | `#A8A29E` | Decorative glyphs, disabled icons, placeholder *icons*. **Never text that carries information.** | 2.5:1 | n/a |
| `info` | `#1D4ED8` | Selection, citations, links, focus | **6.7:1** | 6.2:1 |
| `info-bg` | `#EEF3FF` | Selection/citation tint | n/a | n/a |
| `info-line` | `#C7D5FB` | Selection border | n/a | n/a |
| `info-solid` | `#2563EB` | Selected-radio fill, active rule (white text on it: 5.2:1) | n/a | n/a |
| `success` | `#047857` | Verified, resolved, Agent Ready | **5.5:1** | 5.1:1 |
| `success-bg` | `#ECFDF5` | Patched-line tint, resolved choice tint | n/a | n/a |
| `success-line` | `#A7F3D0` | Resolved border | n/a | n/a |
| `success-solid` | `#047857` | Filled check marks (white on it: 5.5:1) | n/a | n/a |
| `warning` | `#B45309` | Needs decision, risk flags, contradictions, unverified | **5.0:1** | 4.6:1 |
| `warning-bg` | `#FFFAEB` | Unresolved gate tint, contradiction tint | n/a | n/a |
| `warning-line` | `#F6DFA0` | Unresolved border | n/a | n/a |
| `warning-solid` | `#D97706` | Status dots/icons only (no text on it) | n/a | n/a |
| `danger` | `#BE123C` | Churn risk, errors, over-limit | **6.3:1** | 5.8:1 |
| `danger-bg` | `#FFF1F2` | Error tint | n/a | n/a |
| `danger-line` | `#FECDD3` | Error border | n/a | n/a |
| `danger-solid` | `#E11D48` | Dots/icons only | n/a | n/a |
| `scrim` | `#1C1B19` @ 28% | Overlay backdrop (`bg-scrim/30`) | n/a | n/a |

Rules:
- Semantic text on its own tint (for example `text-warning` on `bg-warning-bg`) stays ≥ 4.6:1. Never put semantic text on `canvas` *and* a tint at once.
- `fg-subtle` is the floor for any readable text, including 11px captions.
- Signal-type colors (citation dots): churn → `danger-solid`, blocker → `warning-solid`, workflow friction → `fg-faint`, feature request → `info-solid`. These are **dots, not text**, so the 3:1 non-text contrast rule applies and all four pass on white.

### 2.3 `tailwind.config.ts` (replace the `theme.extend` block)

```ts
/**
 * SignalSpec design tokens: "Paper & Ink" editorial light theme.
 *
 * Surfaces:  canvas (desk) → surface (paper) → surface-raised / surface-hover / surface-sunken
 * Borders:   line (hairline) → line-strong (hover / input)
 * Text:      fg (ink) → fg-muted → fg-subtle (min readable) · fg-faint (decorative only)
 * Semantic:  info (selection, citations) · success (verified, ready) · warning (decide, risk) · danger (churn, error)
 *            Each tone: DEFAULT text · bg tint · line border · solid fill. Color only ever carries meaning.
 */
extend: {
  colors: {
    canvas: '#F7F6F3',
    surface: { DEFAULT: '#FFFFFF', raised: '#FBFAF8', hover: '#F1F0EC', sunken: '#F4F3EF' },
    line: { DEFAULT: '#E8E6E1', strong: '#D6D3CC' },
    fg: { DEFAULT: '#1C1B19', muted: '#57534E', subtle: '#6F6A64', faint: '#A8A29E' },
    info: { DEFAULT: '#1D4ED8', bg: '#EEF3FF', line: '#C7D5FB', solid: '#2563EB' },
    success: { DEFAULT: '#047857', bg: '#ECFDF5', line: '#A7F3D0', solid: '#047857' },
    warning: { DEFAULT: '#B45309', bg: '#FFFAEB', line: '#F6DFA0', solid: '#D97706' },
    danger: { DEFAULT: '#BE123C', bg: '#FFF1F2', line: '#FECDD3', solid: '#E11D48' },
    scrim: '#1C1B19',
  },
  fontFamily: {
    sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
    display: ['var(--font-display)', 'ui-serif', 'Georgia', 'serif'],
    mono: ['var(--font-mono)', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'monospace'],
  },
  fontSize: {
    '2xs': ['0.6875rem', { lineHeight: '1rem' }],          // 11/16 – kbd, tiny caps only
    meta: ['0.75rem', { lineHeight: '1.125rem' }],          // 12/18 – meta lines, captions
    body: ['0.875rem', { lineHeight: '1.375rem' }],         // 14/22 – default prose
    lead: ['0.9375rem', { lineHeight: '1.5rem' }],          // 15/24 – gate questions, option titles
    'display-sm': ['1.1875rem', { lineHeight: '1.625rem', letterSpacing: '-0.005em' }], // 19/26 – spec h3
    display: ['1.875rem', { lineHeight: '2.25rem', letterSpacing: '-0.015em' }],        // 30/36 – opportunity h1
  },
  borderRadius: {
    // Tailwind defaults stay (md 6px, lg 8px, xl 12px). One addition for paper sheets:
    paper: '14px',
  },
  boxShadow: {
    paper: '0 0 0 1px rgba(28,25,23,0.06), 0 1px 2px rgba(28,25,23,0.04)',
    raised: '0 0 0 1px rgba(28,25,23,0.06), 0 1px 2px rgba(28,25,23,0.05), 0 6px 16px -4px rgba(28,25,23,0.08)',
    overlay: '0 0 0 1px rgba(28,25,23,0.08), 0 12px 32px -8px rgba(28,25,23,0.16), 0 32px 64px -24px rgba(28,25,23,0.20)',
    'inset-rule': 'inset 2px 0 0 #2563EB',
  },
  spacing: { 13: '3.25rem', 18: '4.5rem' },                // 52px header, 72px chapter gap
  transitionTimingFunction: { snappy: 'cubic-bezier(0.2, 0.8, 0.2, 1)' },
  keyframes: {
    'fade-in': { from: { opacity: '0' }, to: { opacity: '1' } },
    'modal-in': {
      from: { opacity: '0', transform: 'translateY(6px) scale(0.985)' },
      to: { opacity: '1', transform: 'translateY(0) scale(1)' },
    },
    'drawer-in': { from: { transform: 'translateX(24px)', opacity: '0' }, to: { transform: 'translateX(0)', opacity: '1' } },
    'toast-in': { from: { transform: 'translateY(8px)', opacity: '0' }, to: { transform: 'translateY(0)', opacity: '1' } },
    'patch-flash': {
      '0%': { backgroundColor: 'rgba(16,185,129,0.16)', boxShadow: 'inset 2px 0 0 #059669' },
      '100%': { backgroundColor: 'rgba(16,185,129,0)', boxShadow: 'inset 2px 0 0 rgba(5,150,105,0)' },
    },
    'progress-pulse': { '0%, 100%': { opacity: '1' }, '50%': { opacity: '0.55' } },
    'progress-indeterminate': { from: { transform: 'translateX(-100%)' }, to: { transform: 'translateX(250%)' } },
  },
  animation: {
    'fade-in': 'fade-in 160ms ease-out',
    'modal-in': 'modal-in 200ms cubic-bezier(0.2, 0.8, 0.2, 1)',
    'drawer-in': 'drawer-in 260ms cubic-bezier(0.2, 0.8, 0.2, 1)',
    'toast-in': 'toast-in 220ms cubic-bezier(0.2, 0.8, 0.2, 1)',
    'patch-flash': 'patch-flash 1.8s ease-out',
    'progress-pulse': 'progress-pulse 1.4s ease-in-out infinite',
    'progress-indeterminate': 'progress-indeterminate 1.2s ease-in-out infinite',
  },
},
```

> The drawer animation changes from a full `translateX(100%)` slide to a short 24px slide plus fade. On a light UI, a full-width white slab sweeping in feels heavy. The short slide reads as "a sheet placed on the desk."

### 2.4 `src/app/globals.css`

```css
@tailwind base;
@tailwind components;
@tailwind utilities;

@layer base {
  :root { color-scheme: light; }

  html { @apply bg-canvas text-fg; -webkit-text-size-adjust: 100%; }

  body {
    @apply min-h-screen bg-canvas font-sans text-body text-fg antialiased;
    font-feature-settings: 'cv11', 'ss01', 'ss03';
    text-rendering: optimizeLegibility;
  }

  ::selection { background-color: rgba(37, 99, 235, 0.16); color: #1c1b19; }

  :focus-visible { outline: none; }

  code, kbd, samp, pre { @apply font-mono; font-feature-settings: 'calt' 0, 'liga' 0; }

  * { scrollbar-width: thin; scrollbar-color: rgba(28, 25, 23, 0.18) transparent; }
}

@layer utilities {
  /* Visible keyboard focus shared by every interactive primitive. */
  .focus-ring {
    @apply focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-info-solid/45 focus-visible:ring-offset-2 focus-visible:ring-offset-surface;
  }
  /* Highlight a line freshly injected by a Decision Gate patch. */
  .patched-line { @apply animate-patch-flash rounded-md; }
  /* Brief ink-blue pulse on a transcript span targeted by an `[S-XX]` citation. */
  .citation-flash { animation: citation-flash 1.2s ease-out; }
  /* Editorial quote: verbatim customer evidence. */
  .quote { @apply font-display text-[15px] leading-6 text-fg; font-variation-settings: 'opsz' 16; }
}

@keyframes citation-flash {
  0% { background-color: rgba(37, 99, 235, 0.18); }
  100% { background-color: rgba(37, 99, 235, 0); }
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 1ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 1ms !important;
  }
}
```

### 2.5 Fonts (`src/app/layout.tsx`)

| Role | Family | Loader | Used for |
|---|---|---|---|
| Sans (UI + prose) | **Inter** (kept) | `Inter({ subsets: ['latin'], variable: '--font-sans', display: 'swap' })` | All UI text and body prose |
| Display serif | **Newsreader** (new) | `Newsreader({ subsets: ['latin'], variable: '--font-display', display: 'swap', style: ['normal', 'italic'], axes: ['opsz'] })` | Opportunity `h1`, spec section `h3`s, chapter titles, verbatim quotes (`.quote`) |
| Mono | **JetBrains Mono** (kept) | unchanged | Paths, ids, `[S-04]`, scores, %, CLI, kbd |

Also update `viewport` to `themeColor: '#F7F6F3', colorScheme: 'light'` and add `${display.variable}` to the `<html>` className.

Why this pairing: Inter keeps the existing dense-UI metrics and its `cv11/ss01/ss03` features, so there is no layout churn. Newsreader's optical sizing reads well at both 15px (quotes) and 30px (titles), and it gives the light theme its editorial character with one added font.

### 2.6 Type scale and usage

| Token | Size/LH | Family · weight | Use |
|---|---|---|---|
| `text-display` | 30/36 | display · 500 | Opportunity title (`h1`). Mobile: `text-[24px] leading-[30px]` |
| `text-display-sm` | 19/26 | display · 500 | Chapter titles (`h2`), spec section titles (`h3`) |
| `text-lead` | 15/24 | sans · 500 | Gate questions, option titles, drawer titles |
| `text-body` | 14/22 | sans · 400 | Prose (summaries, spec body, approach summaries). **Replaces 13px** as the reading size. |
| `text-[13px]` | 13/20 | sans · 400/500 | Dense UI: queue titles, buttons (`md`), list rows |
| `text-meta` | 12/18 | sans · 400 | Meta lines, captions, helper text |
| `text-2xs` | 11/16 | mono | Only: `Kbd`, citation chips, tiny tabular badges |

**Retire `uppercase tracking-wider` section labels** (currently 9 call sites). Replace them with sentence-case `text-meta font-medium text-fg-subtle`. Uppercase micro-labels are a big part of the "control panel" look.

### 2.7 Spacing, radii, elevation, z-index, motion

- **Grid:** 4px base. Rhythm inside paper: 8 / 12 / 16 / 24. Between spec sections: 40px. Between chapters: 72px (`gap-18`).
- **Radii:** controls `rounded-md` (6px), rows/tiles `rounded-lg` (8px), cards/drawers' inner wells `rounded-xl` (12px), paper sheets `rounded-paper` (14px), pills `rounded-full`.
- **Elevation:** canvas (0) → paper `shadow-paper` → hovered/selected `shadow-raised` → drawers, modals, popovers and toasts `shadow-overlay`. No borders on paper: `shadow-paper` already includes a 1px 6% ring, so a separate `border` would double the edge.
- **z-index:** header `z-30`, sticky chapter nav `z-20`, sticky readiness `z-10` (inside main), popovers/tooltips `z-40`, replay toast `z-40`, drawers/modals `z-50` (unchanged).
- **Motion:** hover/press 120–150ms; state changes 180–200ms; overlays 220–260ms; queue FLIP 360ms (unchanged); readiness fill 500ms `ease-snappy` (unchanged).

### 2.8 Class migration map (mechanical sweep)

| Old (dark) | New (light) |
|---|---|
| `text-sky-300` / `text-sky-400` | `text-info` |
| `bg-sky-400/10`, `bg-sky-400/[0.06]`, `bg-sky-400/15` | `bg-info-bg` |
| `border-sky-400/2x`, `border-sky-400/4x–60` | `border-info-line` (rest) / `border-info-solid` (selected) |
| `bg-sky-400` (solid) | `bg-info-solid` |
| `ring-sky-400/xx` | `ring-info-solid/40` |
| `text-emerald-300/400` | `text-success` |
| `bg-emerald-400/10`, `/[0.06]` | `bg-success-bg` |
| `border-emerald-400/xx` | `border-success-line` |
| `bg-emerald-400` (solid) | `bg-success-solid` |
| `text-amber-200/300/400`, `text-amber-100/80` | `text-warning` (prose inside warning tint: `text-fg-muted`) |
| `bg-amber-400/10`, `/[0.03–0.06]` | `bg-warning-bg` |
| `border-amber-400/xx` | `border-warning-line` |
| `bg-amber-400` (dot) | `bg-warning-solid` |
| `text-rose-300` | `text-danger` |
| `bg-rose-400/10`, `/[0.06]` | `bg-danger-bg` |
| `border-rose-400/xx` | `border-danger-line` |
| `bg-rose-400` | `bg-danger-solid` |
| `bg-white/[0.04]`, `bg-white/[0.06]` | `bg-surface-hover` |
| `bg-black/60`, `bg-black/70` | `bg-scrim/30` |
| `bg-canvas` *inside paper* (wells, inputs) | `bg-surface-sunken` |
| `text-canvas` on a solid fill | `text-white` |
| `hover:bg-white/85` (primary) | `hover:bg-fg/90` |
| `shadow-[inset_0_0_0_1px_rgba(255,255,255,0.14)]` | `shadow-paper` |
| `accent-sky-400` (checkbox) | `accent-info-solid` |
| `uppercase tracking-wider text-2xs/text-xs text-fg-subtle` | `text-meta font-medium text-fg-subtle` |

---

## 3. Information architecture and spatial layout

### 3.1 The flow: four chapters, one scroll

The workspace becomes **one continuous, chaptered document** with a sticky chapter navigator. The four steps of the job are explicit:

```
1 Opportunity  →  2 Approach  →  3 Decisions & spec  →  4 Ship
(queue + lens      (solution         (decision gates,         (agent CLI /
 + why it ranks)    options)          readiness, spec)         engineer packet)
```

**Why one scroll and not a wizard or tabs?** The interaction tests (and the product's "watch it recompute" promise) depend on every stage being mounted together. A gate click must patch spec lines *and* the handoff status at the same moment, and tests check DOM order (spec section 5 comes before the `Handoff mode` radiogroup). Tabs or a wizard would unmount stages. The chapter nav gives a wizard's sense of place without hiding anything.

Chapters 3 and 4 appear only once solution options exist (same condition as today: `selectedSolutionSet && compiledSpec`). Until then the nav shows them as locked steps, and Chapter 2's empty state is the single obvious next action.

### 3.2 Desktop wireframe (≥1024px)

```
┌───────────────────────────────────────────────────────────────────────────────────────────────┐
│ ←  ◰  dubinc/dub  Demo   ⎇ a1b2c3d            24 signals · 12 accounts     Ingest  Evidence 24  ● Anthropic │ 52px header (canvas, hairline bottom)
├──────────────────────────┬────────────────────────────────────────────────────────────────────┤
│ Opportunities  4 clusters│  ① Opportunity  ② Approach  ③ Decisions  ④ Ship            [chapter nav, 44px sticky]
│ [Balanced│Stop Churn│Quick]│ ─────────────────────────────────────────────────────────────────── │
│ Weighs impact vs effort. │  ╭─ paper ──────────────────────────────────────────────────────╮  │
│                          │  │ Opportunity #1 · Balanced                                    │  │
│ #1  Invite RBAC policy   │  │ Workspace invite RBAC policy            (serif 30px h1)      │  │
│     9 accts · Est. E0 2.4│  │ 9 accounts · Missing capability · Merged + CL-04             │  │
│     [S-01][S-04]… +2 1.84│  │ Summary prose with inline [S-04] footnote chips…            │  │
│ ──────────────────────── │  │ Evidence  [S-01][S-04][S-06]…  View all in transcript →      │  │
│ #2  CSV export timeouts  │  │ ▸ Why this ranks #1   (score breakdown disclosure)           │  │
│     …                    │  │ ┊ Tension: Admin-only invites  vs  Self-serve 7-day links    │  │
│ #3 …                     │  ╰──────────────────────────────────────────────────────────────╯  │
│                          │                                                                    │
│ (queue: canvas, rows,    │  Choose an approach                      Show details ⌄            │
│  selected row = paper)   │  ╭ A ───────────╮ ╭ B ✓ ─────────╮ ╭ C ───────────╮                │
│                          │  │ Tactical…    │ │ Architectural│ │ Guardrail…   │                │
│ 360px / xl 384px         │  ╰──────────────╯ ╰──────────────╯ ╰──────────────╯                │
│ own scroll               │                                                                    │
│                          │  ╭─ paper ─ Readiness 80% ▓▓▓▓▓▓▓▓░░  1/2 resolved   (sticky) ──╮  │
│                          │  │ Decisions                                                    │  │
│                          │  │  DG-02  Should reusable 7-day links…?   [ A … ] [ B … ]       │  │
│                          │  │ The spec (720px measure, serif section heads)                 │  │
│                          │  │  1 Problem Statement · 2 Solution Architecture · 3 Scope …    │  │
│                          │  ╰──────────────────────────────────────────────────────────────╯  │
│                          │                                                                    │
│                          │  Ship   .claude/specs/workspace-invite-rbac-policy.md   ● 1 Decision Gate unresolved │
│                          │  ╭─ paper ─ [ 1. Launch Coding Agent | 2. Hand Off to Engineer ] ─╮ │
│                          │  │  $ claude "Implement the verified specification at …"  [Copy] │ │
│                          │  ╰───────────────────────────────────────────────────────────────╯ │
└──────────────────────────┴────────────────────────────────────────────────────────────────────┘
                                                              ╭ Replay toast (Path A only) ╮ bottom-left of main
```

### 3.3 Geometry

| Region | Spec |
|---|---|
| Root | `flex min-h-screen flex-col lg:h-screen lg:min-h-0 bg-canvas` (unchanged behavior: the page doesn't scroll on desktop, panes do) |
| Header | `h-13` (52px), `px-4 lg:px-5`, `bg-canvas/90 backdrop-blur-sm border-b border-line`, `z-30`, `shrink-0`. Single row on ≥md; wraps to two rows below md. |
| Queue rail | `lg:w-[360px] xl:w-[384px]`, `lg:border-r border-line`, `lg:overflow-y-auto`, bg `canvas`. Header sticky inside the rail. |
| Main | `min-w-0 flex-1 lg:overflow-y-auto` (scroll container; id `workspace-main` for chapter scrolling). |
| Chapter nav | `sticky top-0 z-20 h-11` (44px) inside main, `bg-canvas/90 backdrop-blur-sm`, hairline bottom only once scrolled (via `IntersectionObserver` sentinel; optional, static hairline is fine). |
| Content column | `mx-auto w-full max-w-[1040px] px-5 lg:px-10 pt-8 pb-24`, chapters separated by `gap-18` (72px). |
| Document measure | Prose blocks (summary, spec sections) are capped at `max-w-[720px]`. Options grid and tables may use the full 1040px. |
| Readiness bar | `sticky top-11 z-10` (sits under the chapter nav), inside the spec paper. 56px tall. |
| Drawers | `max-w-xl` (576px) default; Evidence `max-w-5xl` (1024px) split view on ≥lg; RepoGraph `max-w-3xl`. |
| Modals | `max-w-lg` (BYOK), top offset `pt-[10vh]`. |

### 3.4 Sticky stack (desktop)

1. App header (fixed, outside scroll).
2. Queue header (sticky top-0 inside the queue rail): title, count, lens control, lens caption.
3. Chapter nav (sticky top-0 inside main).
4. Readiness bar (sticky top-11 inside main, only while the spec paper is in view; it is `sticky` relative to the spec section, so it leaves with it).

### 3.5 Responsive (<1024px)

- Header wraps into two rows: row 1 is identity (back, mark, repo, source), row 2 is meta + actions (actions collapse to icon buttons with `aria-label` and visible tooltips; `Evidence` keeps its count).
- The queue stacks above main, as today, but is capped at `max-h-[45vh] overflow-y-auto` with the lens control sticky, so the selected opportunity is reachable without a long scroll.
- Chapter nav becomes sticky at `top-0` of the viewport (the page scrolls, not main) and shows numbers only (`①②③④`) below 480px, with labels in `aria-label`.
- Option cards stack (1 column), and the "Show details" toggle stays.
- Evidence drawer stacks transcript over cards (current behavior).

### 3.6 Progressive disclosure matrix

What is shown by default, what is one action away, and what leaves the main view.

| Information | Default (glanceable) | On demand | Removed from view |
|---|---|---|---|
| Rank | `#1` on queue row (quiet mono) | n/a | Detail-header `#rank` mono chip (moves into the eyebrow sentence "Opportunity #1 · Balanced") |
| Priority score | Right-aligned quiet mono number on queue row | Formula, weighted impact, α in "Why this ranks #N" disclosure | Bordered `P 1.84` box |
| Effort | `Est. E0 2.4` in queue meta line; "Est. effort 2.4" sentence in header | E0/E1 explanation in breakdown | Effort badge in detail header |
| Accounts | Meta sentence | Dedup method (author vs text similarity) in tooltip/breakdown | Separate accounts badge |
| Capability relation | Meta sentence (rose dot only for "Bug in flow") | n/a | Capability badge |
| Contradiction | Amber "Tension" marker on queue row; full callout in Chapter 1 | Side labels via `title` on the queue marker | Truncated "Contradiction: A vs B" badge |
| Strategy formula | Lens caption (plain-language `config.description`) | Formula in breakdown; α revealed on hover/focus of lens control | Mono formula line under lens control |
| α exponents | Hidden visually until lens control hover/focus (still in DOM; test contract) | Hover/focus | n/a |
| Shortcut hints `1 2 3` | Revealed on lens control hover/focus | n/a | Always-on Kbd chips |
| Cluster id `CL-03` | n/a | Breakdown footer + Evidence/override UI | Detail header |
| Solution fingerprint `fp …` | n/a | `title` attribute on the options heading | Visible mono text |
| Option files, resolves/defers, trade-offs | Count line ("4 files · resolves 5") | "Show details" toggles all 3 cards together | n/a |
| Readiness breakdown (Option/Paths/Gates/Evidence) | Total % + bar + "1/2 resolved" | "Breakdown" disclosure in readiness bar | Always-on mono `dl` row |
| Spec slug filename | Ship chapter header (once) | n/a | Readiness bar repeat |
| Repo · source in handoff | n/a | n/a | Handoff header badge (already in app header) |
| Local Agent Bridge (disabled) | One-line status + short how-to caption | n/a | Bordered explanatory box |
| Coming-soon connectors | Compact quiet list at the end of agent mode | n/a | Full bordered cards at 60% opacity |
| Override tools (modules/merge/split) | `Edit / Override` revealed on row hover/selection | Inline panel | n/a |
| Signal overrides | Quiet toolbar on each Evidence card | n/a | n/a |
| `Unverified unique authors` warning | Amber dot beside "accounts" in header with tooltip; banner inside Evidence drawer (unchanged text) | Tooltip | Long amber badge in header |
| Stage numbers (`Stage 4 ·`, `S0..S5`, `Stages 1–2`) | n/a | SSE rails keep stage names | Stage jargon in headings |

---

## 4. Component-by-component redesign blueprint

Each subsection lists **Look**, **Behavior**, and **Keep** (test or ARIA contracts that must not change). Keep markers point to §5.2.

### 4.1 Shared UI primitives (`src/components/ui/*`)

**Button**
- `primary`: `bg-fg text-white shadow-[0_1px_0_rgba(255,255,255,0.12)_inset] hover:bg-fg/90 active:bg-fg disabled:bg-fg/30`
- `secondary`: `bg-surface text-fg shadow-paper hover:bg-surface-raised hover:shadow-raised` (no border class; the ring sits in the shadow)
- `ghost`: `text-fg-muted hover:bg-surface-hover hover:text-fg`
- `danger`: `text-danger hover:bg-danger-bg` (ghost-style. Destructive actions in this app are secondary, e.g. "Clear Session Key".)
- Sizes: `sm` h-7 px-2.5 text-meta, `md` h-8 px-3 text-[13px], `lg` h-10 px-4 text-body. Radius `rounded-md` (sm/md), `rounded-lg` (lg).
- Keep `buttonClasses()` and its signature.

**Badge** becomes a "status pill". Use it only for states.
- Base: `inline-flex h-5 items-center gap-1 rounded-full px-2 text-2xs font-medium tabular-nums` (no border by default).
- Tones: `neutral` → `bg-surface-hover text-fg-muted`; `info` → `bg-info-bg text-info`; `success` → `bg-success-bg text-success`; `warning` → `bg-warning-bg text-warning`; `danger` → `bg-danger-bg text-danger`.
- `mono` prop unchanged.
- Add optional `dot?: boolean`, which renders a 6px leading dot in the tone's `solid`. This replaces many icon+text badges.

**Card**: paper.
- `rounded-paper bg-surface shadow-paper`. `interactive` adds `transition-shadow hover:shadow-raised`.
- No border class (see §2.7).

**Input**
- `h-9 rounded-md bg-surface px-3 text-[13px] text-fg placeholder:text-fg-subtle shadow-[inset_0_0_0_1px_#D6D3CC] hover:shadow-[inset_0_0_0_1px_#A8A29E] focus:shadow-[inset_0_0_0_1px_#2563EB,0_0_0_3px_rgba(37,99,235,0.15)]`
- `invalid` uses `danger-solid` for the ring.
- Placeholder uses `fg-subtle` (readable), not `fg-faint`.

**SegmentedControl**
- Track: `rounded-lg bg-surface-hover p-0.5` (no border).
- Selected segment: `bg-surface text-fg shadow-paper`. Unselected: `text-fg-muted hover:text-fg`.
- Badge: selected `bg-info-bg text-info`, unselected `bg-surface-sunken text-fg-subtle`.
- **New optional API (additive):** `SegmentedOption.description?: ReactNode`, rendered under the label and wired via `aria-describedby` (so the accessible *name* stays the label). Also `size?: 'sm' | 'md' | 'lg'`, where `lg` renders tiles (`min-h-14 px-4 py-2.5 text-left`, label `text-[13px] font-medium`, description `text-meta text-fg-subtle`). Used by the handoff mode switch.
- Keep: `role="radiogroup"` + `aria-label`, `role="radio"` + `aria-checked`, roving tabindex, arrow/Home/End keys.

**ProgressBar**
- Track `h-1.5 rounded-full bg-surface-hover`. Fills: `neutral` → `bg-fg`, `info` → `bg-info-solid`, `success` → `bg-success-solid`, `warning` → `bg-warning-solid`.
- `showValue` text stays `font-mono tabular-nums` (it renders only inside live SSE rails, never next to the readiness total, so §5.2 C-22 holds).

**Kbd**: a light key cap.
- `h-5 min-w-5 rounded-[5px] bg-surface px-1 font-mono text-2xs text-fg-muted shadow-[inset_0_-1px_0_#D6D3CC,0_0_0_1px_#E8E6E1]`

**MonoText**: tones remapped. `default` → `text-fg`, `muted` → `text-fg-muted`, `subtle` → `text-fg-subtle`, `success` → `text-success`, `warning` → `text-warning`, `info` → `text-info`.

**ModalShell / DrawerShell**
- Backdrop `bg-scrim/30 animate-fade-in` (no blur).
- Panel: `bg-surface shadow-overlay`; modal `rounded-paper`; drawer gets a left rounded edge on ≥sm (`sm:rounded-l-paper`) with `inset-y-2 right-2` (an 8px gutter, so it reads as a floating sheet; full-bleed below sm).
- Header: no bottom border. `px-6 pt-5 pb-3`, title `text-lead font-semibold text-fg`, description `text-meta text-fg-subtle mt-1 max-w-prose`.
- Body `px-6 py-4`. Footer: `border-t border-line bg-surface-raised px-6 py-3` (the only hairline: it marks where actions live).
- Close button: `size-8 rounded-md text-fg-subtle hover:bg-surface-hover hover:text-fg`.
- Add `width: 'xxl'` → `max-w-5xl` for Evidence.
- Keep: `role="dialog"`, `aria-modal="true"`, `aria-labelledby`→`h2`, close labels **`Close panel`** (drawer) / **`Close dialog`** (modal), `useDialogBehavior` (focus trap, Escape stack, scroll lock, `[data-autofocus]`).

### 4.2 Workspace top bar (`WorkspaceShell.tsx` header)

**Look** (single 52px row):
```
←  ◰  dubinc/dub  Demo  ⎇ a1b2c3d          24 signals · 12 accounts •          Ingest   Evidence 24   ● Anthropic
```
- **Left (identity):** back arrow (ghost icon button, `aria-label="Back to home"` kept), mark, repo name in `font-mono text-[13px] font-medium text-fg`, then a source pill: `Badge tone="neutral"` with sentence-case text (`Demo`, `Public · 24h`, `Private`, `Local`), info tone only for Demo. Then the RepoGraph trigger as a **ghost text button**: `⎇ a1b2c3d` (mono, `fg-muted`). Token count moves into the RepoGraph drawer and the button's `title`. Not indexed: `⎇ Not indexed` in `text-warning`.
- **Center (meta):** one quiet `text-meta text-fg-subtle` sentence: `<span>24 signals · 12 accounts</span>` with numbers `font-mono tabular-nums text-fg`. If `!authorDedupVerified`, append a 6px `bg-warning-solid` dot with `title` and `aria-label` "Unverified unique authors — deduped by text similarity". **Do not** use the word "signals" in any other `header span` (C-1). Sync failure: `Badge tone="danger" dot` "Sync failed" with the error in `title`.
- **Right (actions):** `Ingest feedback` (ghost, Upload icon; demo label `Pre-Indexed Demo`), `Evidence` (secondary, ScrollText icon, count chip `bg-surface-hover font-mono`), key status as a ghost button: `● Anthropic` (green dot = key or passcode present) / `● Add key` (amber dot). The provider name is shown in sans, sentence case.
- No `h1` in the header (the opportunity title is the page's only `h1`; C-12).

**Stage 0 (not indexed) banner:** moves from a full-width band under the header into **the top of main** (above Chapter 1) as a paper card with one primary action: "Index this repository" / "Add an API key". Its live `SSEProgressRail` renders inside the same card. This keeps the header stable and puts the first action where the eye lands.

**Path A replay:** moves from a band under the header to a **floating toast** (`fixed bottom-5 left-5 lg:left-[calc(384px+20px)] z-40 w-[360px] animate-toast-in rounded-paper bg-surface shadow-overlay`). Dismissing it does not shift the layout. It must not set `aria-modal` (that would disable lens shortcuts, see `StrategyLensSwitcher`). Keep the `Pipeline replay` region, step texts, `Skip` + `Esc` (C-30..C-33).

**Loading / error:** loading becomes a centered skeleton (header bar + 3 queue row skeletons + paper skeleton, using `bg-surface-hover animate-progress-pulse`) with the existing `role="status"` text "Hydrating workspace…" kept as `sr-only` + visible small caption. Error is a centered paper card, otherwise unchanged copy.

**Chapter nav (new local component in `WorkspaceShell.tsx`, ~40 lines):**
- `<nav aria-label="Workspace steps">` with 4 `<button type="button">`s: `Opportunity`, `Approach`, `Decisions`, `Ship`.
- Each shows a 20px circle: number (pending), `Check` icon in `success` (done), filled ink (current = last chapter scrolled past its top). Locked chapters get `disabled` and `fg-faint` styling.
- Done rules: Opportunity is done when a cluster is selected. Approach is done when `compiledSpec.selectedOptionTier !== null`. Decisions is done when `readiness.resolvedGatesCount === readiness.totalGatesCount` and an option is selected. Ship is never "done" (it is an action).
- Click: `document.getElementById('chapter-…')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })` (optional chaining matters: jsdom has no `scrollIntoView`). Chapter anchors get `scroll-mt-14`.
- **Must not render:** `%` values, the strings `Agent Ready`, `resolved`, `Decision Gate`, any `role="radio"` / `radiogroup`, or headings (C-14, C-19..C-23).

### 4.3 Opportunity queue and Strategy Lens

**Queue header (sticky, canvas bg, `px-4 pt-4 pb-3`):**
```
Opportunities                                   4 clusters
[ Balanced | Stop Churn | Quick Wins ]          (full width)
Default mix of customer impact and engineering effort.
```
- `h2` "Opportunities" (`text-[13px] font-semibold text-fg`) and count `<span>{n} clusters</span>` (`text-meta text-fg-subtle tabular-nums`; exact text `4 clusters`, C-4).
- Lens control: `StrategyLensSwitcher` full width (`fullWidth`).
- Caption: `STRATEGY_LENS_CONFIG[activeLens].description` in `text-meta text-fg-subtle`, which *replaces* the formula line. It is announced politely (`aria-live="polite"`) so screen-reader users hear the lens meaning on change.
- No bottom border at rest. Add `shadow-[0_1px_0_#E8E6E1]` only when the list has scrolled (optional sentinel).

**StrategyLensSwitcher**
- Segment content: `<span>{label}</span>` + α chip + Kbd.
- α chip `font-mono text-2xs text-fg-subtle` and Kbd get `opacity-0 transition-opacity group-hover/lens:opacity-100 group-focus-within/lens:opacity-100` (add `group/lens` on the control's `className`). On touch they stay hidden. **They must stay mounted:** the widget test reads `α=0.5`, `α=0.0`, `α=1.5` (C-34).
- The α chip keeps `title={config.description}`.
- Keep the `1`/`2`/`3` window shortcuts, the typing-target guard and the `[aria-modal="true"]` guard exactly as they are.

**Queue row (`ClusterCard`), at rest it is a row, not a card:**
```
#1   Workspace invite RBAC policy                                   ↑2
     9 accts · Est. E0 2.4 · Missing capability   ⚠ Tension       1.84
     [S-01] [S-04] [S-06] [S-07] [S-09] +2               Edit / Override ⌄
```
- Container `article`: `group rounded-xl px-3 py-3 transition-[background-color,box-shadow]`.
  - rest: transparent; hover: `bg-surface/60`;
  - selected: `bg-surface shadow-raised` + `shadow-inset-rule` (2px ink-blue left rule). Combine as `shadow-[inset_2px_0_0_#2563EB,0_0_0_1px_rgba(28,25,23,0.06),0_6px_16px_-4px_rgba(28,25,23,0.08)]`.
  - Rows separated by 2px gap only (no dividers).
- **Line 1:** rank `<span>#1</span>` (`font-mono text-meta tabular-nums text-fg-subtle`; selected `text-info`), title `h3` `text-[13px] font-medium leading-snug text-fg` (two-line clamp), `RankDelta` at right (`info` up / `fg-subtle` down, as today).
- **Line 2 (meta sentence, `text-meta text-fg-subtle`, items separated by ` · `):** `{n} accts`, `EffortBadge` rendered as **plain text** `<span title="Estimated from mapped modules">Est. E0 2.4</span>` (verified: `<span class="text-success">Verified E1 2.1</span>`), capability label (with a `bg-danger-solid` 6px dot only for `bug_in_existing_flow`). Contradiction: an inline `TriangleAlert` + `Tension` in `text-warning`, with `title="{sideA} vs {sideB}"`. **Do not render side labels as text on the row** (C-16). Priority at the far right: `<span title="Priority score under {lens}">1.84</span>` `font-mono text-[13px] tabular-nums text-fg-muted` (selected: `text-fg`). It must be its own element whose full text is `X.XX` (C-6).
- **Line 3:** citation chips (max 5, `MAX_CARD_CHIPS` unchanged) + `+N` overflow (`font-mono text-2xs text-fg-subtle`). Chips use the quiet footnote style (§4.8). The `Edit / Override` ghost button sits at the right, revealed on `group-hover`/`focus-visible`/selected/open as today.
- Selecting: the whole line 1–2 area stays one `<button aria-current>` wrapping the `h3` (C-11).

**Override panel (inline, expands under the row):**
- `mt-2 rounded-lg bg-surface-sunken p-3` (one well, no border).
- Tabs: `SegmentedControl size="sm" fullWidth aria-label="Override type"` with radios `Modules` (badge count) / `Merge` / `Split` (C-8).
- Modules: header line `Mapped modules drive effort live` + **exactly one** `EffortBadge` (C-7). Module rows: `font-mono text-meta text-fg-muted` on `bg-surface rounded-md`, remove `X` (`aria-label="Remove {path}"`), `Not in manifest` as `Badge tone="warning"`. Add form: `Input mono aria-label="Add module path"` + `Add` button. Suggestions: a `bg-surface shadow-raised rounded-md` list.
- Merge and Split: same controls and labels; selects restyled (`h-8 rounded-md bg-surface shadow-[inset_0_0_0_1px_#D6D3CC] text-[13px]`). Split list rows use the `.quote`-free compact style (`text-meta text-fg-muted line-clamp-2`), checkbox `accent-info-solid`.
- Keep every label and string in C-7..C-10.

**Empty state:** centered in the rail, `Inbox` icon in a 40px `bg-surface shadow-paper rounded-full`. Copy: "No opportunities yet" / "Ingest customer feedback to extract verified signals and clusters." Primary-sized secondary button `Ingest feedback`.

### 4.4 Main detail: Chapter 1 (cluster header and contradiction), Chapter 2 (solution options)

`SolutionOptionsComparison` keeps its props. Internally it renders **Chapter 1's paper** and **Chapter 2**. `WorkspaceShell` wraps them with `<section id="chapter-opportunity">` / `<section id="chapter-approach">` (or the component accepts an `id` prop per block; implementer's choice, smallest diff wins).

**Chapter 1: Opportunity paper** (`Card`, `p-8 lg:p-10`):
- Root element is a `<div>`, **not `<header>`** (C-1 guard).
- Eyebrow (`text-meta text-fg-subtle`): `Opportunity #{rank} · {lensLabel}`. No ids.
- `h1` title: `font-display text-display text-fg` (C-12).
- Meta sentence (`text-[13px] text-fg-muted`, `mt-2`): `{n} accounts · {capability label} · Est. effort {E}` (or `Verified effort {E}`). If merged: `· Merged <span>+ CL-04</span>` (the inner span text must be exactly `+ CL-04`, C-15). **Avoid the word "signals"**; say "quotes" or "evidence."
- Summary: `mt-5 max-w-[720px] text-body text-fg` with inline citations (`renderTextWithCitations`).
- Evidence strip (`mt-5 flex flex-wrap items-center gap-1.5`): label `Evidence` (`text-meta font-medium text-fg-subtle`), all chips, then a ghost link-button `View in transcript →` that calls `onSelectCitation(cluster.signalIds[0])` (opens the drawer on the first quote; no new API).
- **"Why this ranks #N" disclosure** (`<details>` styled, `mt-6`): summary `text-meta font-medium text-fg-muted` with a chevron. Body is a 2-column `dl` (`text-meta`, values `font-mono tabular-nums`): Priority `{priorityScore.toFixed(2)}`, Weighted impact `{weightedImpactSum.toFixed(2)}`, Effort `E0/E1 {score}` + stage word, Accounts `{effectiveAccountCount}`, Lens `{label} (α {exponent})`, then the formula `Priority = Σ(w_type · w_seg) / E^α` in a sunken mono line, and `Cluster {cluster.id}` at the bottom. *Note:* the priority value here would add a second `X.XX` element on the page, but outside the queue, so `priorityOf` (scoped `within(queueItem)`) is unaffected. Do not put this disclosure inside the queue.

**Contradiction callout** (inside the same paper, `mt-6`; no nested card):
- `rounded-xl bg-warning-bg p-4` (no border). Header: `TriangleAlert` (`text-warning`) + `Tension in the evidence` (`text-[13px] font-medium text-fg`) + summary (`text-meta text-fg-muted`, wraps, no truncation).
- Two sides in a grid `sm:grid-cols-[1fr_auto_1fr] gap-4 mt-3`. Each side: `<div>` → `<div class="flex items-center gap-2"><span class="text-meta text-fg-subtle">A</span><span class="text-[13px] font-medium text-fg">{label}</span></div>` → chips row. The centre column is a quiet `vs` (`font-display italic text-fg-subtle`).
- **Structure is a contract:** label text in its own element, whose `closest('div').parentElement` contains that side's chips (C-17).

**Chapter 2: Choose an approach**
- Chapter heading row: `h2` `font-display text-display-sm` "Choose an approach" + right-aligned ghost toggle `Show details` / `Hide details` (`aria-expanded`, controls all three cards). `title={solutionSet.clusterFingerprint}` on the heading replaces the visible `fp`.
- Grid: `role="radiogroup" aria-label="Select a solution option"` (kept), `grid gap-4 lg:grid-cols-3`, with the arrow-key handler unchanged.

**Option card** (`article`, click selects):
- rest: `rounded-paper bg-surface p-5 shadow-paper hover:shadow-raised cursor-pointer`; selected: `shadow-[0_0_0_2px_#2563EB,0_6px_16px_-4px_rgba(28,25,23,0.10)]` (a 2px ink ring replaces border + glow).
- Row 1: eyebrow `Option {tier} · {archetype}` (`text-meta font-medium text-fg-subtle`; selected `text-info`) + the radio button at right (20px circle; selected `bg-info-solid text-white`; `role="radio" aria-checked aria-label="Select Option {tier}: {title}" data-option-tier`, C-24).
- Title `text-lead font-semibold text-fg` and tagline `text-meta text-fg-subtle`.
- Facts line (`text-meta text-fg-muted`, ` · ` separated): `Effort {E1}` (mono), `{n} files`, `resolves {resolved}/{resolved+deferred}`. Then risk flags as inline warning text with icons: `Database` "DB migration", `ShieldAlert` "Touches auth / billing" (only when true).
- Approach summary: `text-body text-fg-muted line-clamp-4` (unclamped when details are shown).
- **Details (only when "Show details" is on, rendered in all cards at once):** `mt-4 border-t border-line pt-4` then:
  - Impacted files: rows `[MOD|NEW|CFG]` (mono 10px `fg-subtle`) + path (`font-mono text-meta text-fg break-all`) + status via `FileStatusBadge` (pill, `dot`). Symbols in `text-info` mono 11px, change summary `text-meta text-fg-subtle`.
  - Resolves / Defers chip rows.
  - Contradiction resolution: `rounded-lg bg-warning-bg p-3 text-meta text-fg-muted`.
  - Trade-offs: three compact lists, `Pros` (`text-fg`), `Cons` (`text-fg-muted`), `Risks` (`text-warning`), with `—` bullets.
  - Clicks inside details must `stopPropagation` (as the current `<details>` does) so reading doesn't re-select.
- Why a shared toggle: it allows side-by-side comparison of the same facet across options, which three independent `<details>` cannot do without manual alignment.

**Empty state (no options yet):** a dashed-free paper: `Layers` icon in a 40px `bg-surface-hover rounded-full`, title "Explore three ways to solve this", body "SignalSpec reads the mapped source files and proposes codebase-grounded options with verified paths and effort.", primary button `Generate solution options` (disabled with the reason caption when not indexed). The live `generationRail` renders below.

### 4.5 Chapter 3: Interactive spec compiler and decision gates

`InteractiveSpecCompiler` renders one paper (`Card` with `overflow-clip`) whose root keeps `aria-label="Interactive spec compiler"` on the `<section>`. `WorkspaceShell` wraps it in `<section id="chapter-decisions">`.

**Readiness bar (sticky top-11, inside the paper, 56px):**
```
●  80%  Readiness   ▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░   1/2 resolved   Breakdown ⌄
✓ 100% Agent Ready ▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓  (emerald)
```
- `bg-surface/95 backdrop-blur-sm px-6 lg:px-10 h-14 flex items-center gap-4 border-b border-line rounded-t-paper`.
- Status group `role="status" aria-live="polite" aria-atomic="true"` (kept): pulse dot (`bg-info-solid`) or `CircleCheck` (`text-success`), then **`<span class="font-mono text-xl font-semibold tabular-nums">{total}%</span>`** (C-19: this must be the only `span.font-mono` whose text is `N%`), then the label `Readiness` / `Agent Ready` (exact strings, C-20).
- `ProgressBar` (`flex-1 min-w-[120px]`, `info` → `success` at 100).
- `{resolved}/{total} resolved` as `MonoText tone="subtle"` (exact text, C-21). It moves here from the gates heading so the readiness reason is always visible. If gates are 0, it is omitted.
- `Breakdown` (`<details>` popover, `absolute right-6 top-full mt-2 w-64 bg-surface shadow-overlay rounded-xl p-3`): the four parts (`Option 25/25%`, …) as a `dl` with `font-mono` values **rendered in `dd`/`div`, not `span`** with `%`-only text. Also the unverified paths count (`text-warning`).
- Remove the slug filename from this bar.

**Decisions block (`px-6 lg:px-10 pt-8`):**
- Section head: `h3` `font-display text-display-sm` "Decisions" + caption "Each choice patches the spec below." (`text-meta text-fg-subtle`). Wrap in the `SectionHeading` div structure (C-18 pattern).
- Gate (`li`): `rounded-xl p-4` with **no border**.
  - unresolved: `bg-warning-bg`, left status `Badge tone="warning" dot` "Needs decision";
  - resolved: `bg-surface-raised`, `Badge tone="success" dot` "Decided".
  - Row: `DG-02` (`MonoText tone="subtle" text-2xs`), question `<p>` `text-lead font-medium text-fg`, related chips at right.
  - Context note `text-meta text-fg-subtle mt-1`.
  - Choices: `role="radiogroup" aria-label={gate.question}` (C-23), `grid sm:grid-cols-2 gap-2 mt-3`. Each choice `role="radio" aria-checked data-gate-choice` tile: `rounded-lg bg-surface p-3 text-left shadow-paper hover:shadow-raised`; selected `shadow-[0_0_0_2px_#047857]` + `bg-success-bg/60`; non-selected when decided `opacity-70 hover:opacity-100`. Inside: letter square (`size-5 rounded-md bg-surface-hover font-mono text-[10px]`; selected `bg-success-solid text-white` with `Check`), label `text-[13px] font-medium`, `suggested` caption (`text-2xs text-fg-subtle`) when default and unresolved, contract clause `font-mono text-2xs text-fg-subtle line-clamp-2`.
  - **Do not preview `nonGoalsToAdd` / `acceptanceCriteriaToAdd` text in the tiles** (C-26: those strings must appear only after the patch).
  - Both choices stay mounted after a decision (C-25).
- Keyboard handler unchanged.

**The spec (document body, `px-6 lg:px-10 py-10`, prose capped `max-w-[720px]`):**
- Intro line: `text-meta text-fg-subtle` "Compiled spec · updates live as you decide".
- Section heading (`SectionHeading`, keep the `div > h3` structure): `<div class="flex items-baseline gap-3 pb-3">` with number `font-mono text-meta text-fg-faint` (`1`…`5`) and `h3` `font-display text-display-sm text-fg`. No bottom border.
- Sections spaced `space-y-10`. Titles (regex contracts in C-18):
  1. `Problem Statement` (was "…& Verbatim Customer Evidence")
  2. `Solution Architecture` (was "Selected Solution Architecture & Verified Impacted Files")
  3. `Explicit Scope & Non-Goals`
  4. `Edge Cases & Failure Modes`
  5. `Acceptance Criteria & Execution Contract`
- Body prose `text-body text-fg` with `whitespace-pre-line` and inline chips.
- Section 2 placeholder: `rounded-xl bg-surface-sunken px-4 py-3 text-meta text-fg-muted` keeping the text that starts with `Select Option A, B or C above to compile the architecture section` (C-27).
- Impacted files table: `rounded-xl shadow-paper overflow-x-auto` (this is the one allowed inner box). Header `bg-surface-raised text-meta text-fg-subtle`, rows `divide-y divide-line`, path `font-mono text-meta text-fg`, symbols `font-mono text-meta text-info`, status pill right.
- Scope / Non-goals: two columns (`md:grid-cols-2 gap-8`), each with a `text-meta font-medium text-fg-subtle` label (sentence case: "In scope" / "Non-goals"). Items have no box: marker glyph (`+`, `×`) in `fg-faint`, text `text-body text-fg`.
- Edge cases: a list with `divide-y divide-line` and no outer border. Each item: risk pill (`low` neutral, `medium` warning, `high` danger; sentence case, not uppercase), scenario `text-[13px] font-medium`, handling `text-body text-fg-muted`, chips.
- Acceptance criteria: `Given/When/Then/And` keywords in `font-mono text-2xs font-semibold text-info` (unchanged idea), text `text-body`.
- Execution contract: inside a single sunken well, `rounded-xl bg-surface-sunken p-4 font-mono text-meta text-fg-muted`, `§` markers.
- **Patched lines (`li.patched-line`, C-26):** keep the class and the flash (now an emerald tint + emerald 2px left rule). The tag text stays **`Patched via DG-0X`**, rendered as `Badge tone="success"` at line end: `<span>Patched via {gateId}</span>`, with "Patched via" optionally `text-success/70`.

### 4.6 Chapter 4: Dual handoff (`DualHandoffPanel.tsx`)

`WorkspaceShell` wraps it in `<section id="chapter-ship">` with the chapter heading `h2` "Ship" (`font-display text-display-sm`). The panel itself is one paper.

**Panel header** (keeps `<header>`; must contain no span with the word "signals"):
- Left: `Terminal` icon (`text-fg-subtle`) + `<MonoText>{specPath}</MonoText>` (exact text `.claude/specs/{slug}.md`, C-36).
- Right: status, either `Badge tone="success" dot` **`100% Agent Ready`** or `Badge tone="warning" dot` **`{n} Decision Gate(s) unresolved`** / `{total}% ready` (exact strings, C-35). The warning badge can be wrapped in a ghost button that scrolls to `#chapter-decisions` (text unchanged).
- Remove the `repo · source` badge.

**Mode switch:** `SegmentedControl size="lg" fullWidth aria-label="Handoff mode"` with options:
- `{ value: 'agent', label: '1. Launch Coding Agent', description: 'Run Claude Code against the compiled spec' }`
- `{ value: 'engineer', label: '2. Hand Off to Engineer', description: 'Markdown packet or a pre-filled GitHub issue' }`

Accessible names stay exactly `1. Launch Coding Agent` / `2. Hand Off to Engineer` because descriptions use `aria-describedby` (C-37).

**Agent mode: one hero action, then secondary actions, then advanced:**
1. **Run locally (hero):** `rounded-xl bg-fg p-4` dark terminal well on light paper. It is the only dark surface in the app, deliberately, because it is "the command you paste". `<code data-testid="cli-command">` in `font-mono text-[13px] text-white/90 break-all` with a `$` prompt glyph `text-white/40` placed *outside* the `code` element. Copy button inside the well, top-right: a ghost button styled `text-white/70 hover:bg-white/10`, visible label `Copy`, `aria-label` = `copied === 'cli' ? 'Copied' : 'Copy CLI Command'`. When copied, the visible label is `Copied` with a check (C-38).
   - Contrast: `text-white/90` on `#1C1B19` ≈ 14:1 ✓.
2. **Spec file row** (`mt-4 flex flex-wrap items-center gap-2`): `Download` (primary, `aria-label="Download {specPath}"`), `Copy markdown` (secondary, id `spec`; `aria-label` toggles to `Copied`), `Preview` (ghost + chevron, `aria-expanded`, `aria-label="Preview {specPath}"`). Caption under it: `Save to {specPath} in your repo.` (`text-meta text-fg-subtle`; keep the path inside a `MonoText`).
   - Preview `pre data-testid="spec-preview"`: `rounded-xl bg-surface-sunken p-4 max-h-80 overflow-auto font-mono text-meta text-fg-muted whitespace-pre-wrap`.
3. **Local Agent Bridge** (`mt-6`, subsection label `text-meta font-medium text-fg-subtle` "Run on this machine"):
   - Enabled: buttons `Launch via Local Agent Bridge` (secondary + Rocket) and `Write Spec Only (Dry Run)` (ghost). Exact names, C-39. Result `role="status"` in `rounded-lg bg-success-bg p-3 text-meta text-success` (path + ` · pid N` in mono, then the message). Error `role="alert"` in `bg-danger-bg text-danger`.
   - Checking: `Checking Local Agent Bridge…` (`text-meta text-fg-subtle`, C-40).
   - Disabled: one `<p class="text-meta text-fg-subtle">` with **plain text** (no `<code>` children; C-41): "Off on hosted deployments. For local development set ENABLE_LOCAL_AGENT_BRIDGE=true and TARGET_REPO_DIR, and serve on 127.0.0.1. Use the CLI command above instead."
4. **Coming soon** (`mt-6`, label "More destinations"): a single `divide-y divide-line` list, each row `py-2.5 flex items-center gap-3`: name `text-[13px] text-fg-muted`, description `text-meta text-fg-subtle`, `Badge tone="neutral"` **`Coming Soon`** (exact casing; three of them, C-42). No opacity fade (it hurts legibility); the neutral pill already says "not available".

**Engineer mode:**
- Primary action row first: `Open Pre-Filled GitHub Issue` (primary-styled link when `githubIssueUrl` exists; disabled span otherwise, same text, C-43), `Copy Engineer Packet` (secondary; exact name, `aria-label` toggles to `Copied`), `Download` (secondary, `aria-label="Download {slug}-handoff.md"`, exact, C-44).
- Packet preview `pre data-testid="handoff-preview"`: same sunken well, `max-h-[28rem]`.

### 4.7 Evidence drawer (`EvidenceDrawer.tsx`)

- `DrawerShell width="xxl"` (1024px), title **`Evidence`** (exact; C-45), description "Every highlighted span is an exact match in the scrubbed feedback." No `meta` content containing the word "signals".
- **Toolbar** (`sticky top-0 bg-surface pb-3 z-10`): scope `SegmentedControl size="sm" aria-label="Evidence scope"` with `Active Cluster (n)` / `All Signals (n)` / `Quarantined (n)` (labels exact, C-46) + search `Input aria-label="Search evidence"` (`h-8`, magnifier icon). The author-dedup warning keeps its exact text `Unverified unique authors — deduped by text similarity` with `role="status"`, restyled `rounded-lg bg-warning-bg px-3 py-2 text-meta text-warning`.
- **Split view ≥lg:** `grid lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-6`. Left: the transcript as a reading pane, `lg:sticky lg:top-14 lg:max-h-[calc(100vh-10rem)] overflow-y-auto`. Right: signal cards. Below lg they stack (transcript `max-h-64`).
- **Transcript** (`section aria-label="Verbatim transcript"`, `div data-testid="transcript"`): `rounded-xl bg-surface-sunken p-4 font-mono text-meta leading-6 text-fg-muted whitespace-pre-wrap`. Spans: `button data-signal-span aria-pressed` wrapping `<mark>` (`bg-info-bg text-fg rounded-sm px-0.5`; active `bg-info/15` + `ring-2 ring-info-solid/50` + `citation-flash`) and `<sup>` `[S-XX]` (`text-info text-2xs`). Keep `buildTranscript` and the `sup` (tests strip `sup` to compare text, C-47).
- **Signal card** (`article data-signal-card`): `rounded-xl bg-surface p-4 shadow-paper`; active `shadow-[0_0_0_2px_#2563EB]`.
  - Quote first: `blockquote.quote` (Newsreader 15px), text **`“{verbatimQuote}”`** exact (C-48); excluded → `line-through text-fg-subtle`.
  - Meta line (`mt-2 text-meta text-fg-subtle`, ` · ` separated): `[S-04]` (`MonoText tone="info"`), status pill (`Verified` success dot / `Quarantined` warning), `dup of S-02` (neutral, mono), source label, author (mono, truncate). `Locate` ghost button at the right with `aria-label="Locate {id} in transcript"` (C-49), visible "Locate" + crosshair.
  - Quarantine reason `text-meta text-warning`.
  - **Override toolbar** (`mt-3 pt-3 border-t border-line flex flex-wrap items-center gap-2`), always rendered (tests do not expand anything): `Type for {id}` select, `Segment for {id}` segmented (Enterprise 1.5x / Default 1.0x), `Capability relation for {id}` select, `Score inclusion for {id}` toggle (text `Included in Score` / `Excluded`, `aria-pressed`), `Reset Overrides` ghost (only when overrides exist). Selects: borderless `h-7 rounded-md bg-surface-hover px-2 text-meta text-fg hover:bg-line`, so they read as quiet tokens and not as form fields. Keep every label in C-50.
  - Modules: chips `bg-surface-sunken rounded-md font-mono text-2xs text-fg-muted` with remove (`aria-label="Remove {path} from {id}"`) and `Input aria-label="Add module to {id}"` (`h-7 w-44`, `list` datalist).
- Keep `datalist`, scroll-into-view sync, `revealScope`, and highlight sync logic unchanged.

### 4.8 Citation chip (`CitationChip.tsx`)

- **Chip = footnote.** `inline-flex h-[18px] items-center gap-1 rounded-md px-1.5 font-mono text-2xs tabular-nums text-info bg-info-bg/70 hover:bg-info-bg hover:text-info ring-1 ring-inset ring-info-line/60 align-baseline`. A 5px type dot precedes the label (`aria-hidden`, color per §2.2). Unverified gets `ring-dashed`-equivalent: `border border-dashed border-warning-line bg-warning-bg/60 text-warning` (Tailwind has no dashed ring).
- Accessible name stays exactly `[S-04]`. The dot is `aria-hidden`, and no other text goes inside the button (C-51).
- Unresolved (no signal): `border border-dashed border-line text-fg-subtle` span (unchanged semantics).
- **Popover** (`role="tooltip"`, kept): `w-80 rounded-xl bg-surface p-4 shadow-overlay`. Row 1: type pill (neutral with the type dot), `Enterprise` pill if relevant, id at right. Quote: `.quote` italic `“…”`. Footer: source · author (mono) · `Verified` (success dot) or `Quarantined` pill (C-52). Add a 6px caret (rotated square, `bg-surface shadow-overlay`) pointing to the chip.
- Behavior unchanged: hover/focus opens, Escape closes, click calls `onSelect` with `stopPropagation`.

### 4.9 Feedback ingestion (`FeedbackIngestionPanel.tsx`)

- Title `Ingest feedback`. Remove the `Stages 1–2` meta badge. Description: "Paste raw tickets, call notes or threads. We strip noise and secrets, then verify every extracted quote word-for-word."
- Demo notice: `rounded-xl bg-info-bg p-3 text-meta text-fg-muted` with the `Pre-Indexed Demo` lead in `font-medium text-info`.
- Mode switch `SegmentedControl size="sm" aria-label="Feedback input mode"` (`Paste` / `Upload CSV`) + ghost `Load sample tickets` at right.
- Composer: `textarea aria-label="Raw feedback"`, `h-[22rem] rounded-xl bg-surface-sunken p-4 text-body leading-6 text-fg placeholder:text-fg-subtle font-sans` (sans now: this is prose people read and edit) with a focus ring like `Input`.
- CSV: dropzone `rounded-xl border border-dashed border-line-strong bg-surface-sunken py-10` + row stats as one meta sentence (`12 rows · 9 with author ids · 3 enterprise`) instead of three badges. The first five rows are a `divide-y` list without an outer border.
- Byte gauge: `ByteGauge` keeps `role="progressbar" aria-label="Feedback payload size"`. The visual is a thin bar + `text-meta` `2.1 KB of 150 KB` (keep the exact byte counts in `title`). Over-limit copy stays.
- Footer: blocked reason `text-meta text-fg-subtle mr-auto`; primary `Run extraction` (was "Run Extraction & Clustering") or `Configure BYOK Key` (keep that exact text; the shell's SSE rail test uses it, C-55).
- Live rail below the composer.

### 4.10 RepoGraph drawer (`RepoGraphDrawer.tsx`)

- Title `{repoFullName}` (mono), meta `Badge` `{defaultBranch}`, description "Product map built from the repository (indexer {version})".
- Overview: a 3-up stat row with no box: Commit (`a1b2c3d` mono + full SHA in `title`), Files (`canonicalManifest.length`), Token budget (`ProgressBar` + `n / ceiling` mono). Keep `ProgressBar label="Stage 0 token budget"`.
- Tabs `SegmentedControl aria-label="RepoGraph sections"` unchanged options.
- Capabilities: list with `divide-y`, no outer border; area `text-[13px] font-medium`, summary `text-body text-fg-muted`, paths mono `text-meta text-fg-subtle`.
- Modules: `<details>` rows with layer pill (`Auth / Billing` warning) and file count.
- Manifest: filter input + `rounded-xl bg-surface-sunken` list.

### 4.11 SSE progress rail (`SSEProgressRail.tsx`)

- Live rail: a vertical timeline with no outer card when embedded (the parent paper provides the container); standalone `className` callers can pass padding. Each row: 16px status node (`done` = `success-solid` filled circle with white check; `active` = spinning `LoaderCircle` `text-info`; `pending` = `fg-faint` ring), connecting 1px `bg-line` vertical line, stage name `text-[13px]` (`fg` active / `fg-muted` done). Drop the visible `S0..S5` tags (keep them in `title`). `Cache hit` as `Badge tone="info"`.
- Active row progress: `ProgressBar tone="info" active showValue` + step/detail `text-meta text-fg-subtle`.
- Error: `role="alert"` `rounded-xl bg-danger-bg p-3`: error code `font-mono text-meta text-danger`, message `text-meta text-fg-muted`, actions `Configure BYOK Key` / `Unlock Vertex AI` (primary; exact text) and `Retry` (secondary; exact; only when retryable) (C-55).
- `Cancel` ghost, right-aligned.
- Demo replay: rendered inside the toast (§4.2), same 4 steps, `ProgressBar` + `Skip <Kbd>Esc</Kbd>` (C-30..C-33). `region aria-label="Pipeline replay"` kept.

### 4.12 BYOK modal and Mock checkout (`BYOKSettingsModal.tsx`, `MockCheckoutPanel.tsx`)

- Title `Bring your own key`. Description shortened: "Powers indexing, extraction and solving. Sent with each request, never stored on our servers."
- Provider: `SegmentedControl aria-label="LLM provider" fullWidth` (unchanged). Model hint as one meta line: `Fast · {model}   Deep · {model}` (mono values `fg-muted`).
- Key field: label `text-meta font-medium text-fg`, `Input mono` with reveal button (`Show key` / `Hide key` kept), feedback line `text-meta text-danger`.
- Advanced (models + passcode) under a `<details>` "Advanced: models & reviewer passcode", **open by default when any of those values is already set**. Ids and labels unchanged.
- Claude Code note: `role="note"` `rounded-xl bg-surface-sunken p-3 text-meta text-fg-muted` (neutral, not blue: it is information, not selection).
- Privacy footer line: `Lock` icon + "Stored in this browser tab's sessionStorage only · never persisted or logged" (`text-meta text-fg-subtle`, sans).
- Footer buttons: `Clear Session Key` (danger ghost, left), `Cancel` (ghost), `Save to session` (primary).
- Mock checkout: `role="note"` `rounded-xl bg-warning-bg p-3`, with `TEST MODE` in `font-mono text-warning font-medium`. Card fields as today. `Pay (test mode)` primary. Entitled: `Badge tone="success" dot` "Vertex AI unlocked" + expiry mono. No real payment UI patterns beyond the existing test card (compliance unchanged).

---

## 5. Implementation checklist and test compatibility map

### 5.1 File-by-file plan (in this order)

Each step should leave `npm test` green. Run the full gate (`npm run lint && npx tsc --noEmit && npm test && npm run build`) at steps 3, 7 and 10.

| # | File(s) | Change | Size |
|---|---|---|---|
| 1 | `tailwind.config.ts`, `src/app/globals.css`, `src/app/layout.tsx` | Tokens §2.3–2.5. Newsreader font, `viewport` light. Update the token doc comment. | S |
| 2 | `src/components/ui/*` | §4.1 restyle. Additive APIs only: `Badge.dot`, `SegmentedOption.description` + `size:'lg'`, `DrawerShell width:'xxl'`. Export nothing new besides types. | M |
| 3 | Sweep (all of `src/components/**`, incl. `landing/` + `modals/PrivateRepoPickerModal.tsx`) | Apply the §2.8 class migration map so nothing is invisible on light (mechanical; no layout changes in landing). | M |
| 4 | `WorkspaceShell.tsx` | Header §4.2; Stage 0 card moved into main; replay toast; chapter nav + `section#chapter-*` wrappers; main content column geometry §3.3. | M |
| 5 | `StrategyLensSwitcher.tsx`, `OpportunityQueuePane.tsx` | §4.3: queue header caption, α/Kbd hover reveal, row layout, plain-text `EffortBadge`, override well. | M |
| 6 | `SolutionOptionsComparison.tsx` | §4.4: Chapter 1 paper (div root, eyebrow, meta sentence, breakdown disclosure, contradiction callout); options with shared "Show details". | M |
| 7 | `InteractiveSpecCompiler.tsx` | §4.5: readiness bar (move `x/y resolved` into it, breakdown popover), gates restyle, document typography, section titles shortened. | M |
| 8 | `DualHandoffPanel.tsx` | §4.6: header, `lg` mode switch, terminal hero, aria-labels for shortened buttons, bridge caption, connectors list. | M |
| 9 | `EvidenceDrawer.tsx`, `CitationChip.tsx` | §4.7–4.8: split view, quote-first cards, quiet override toolbar, footnote chips, popover. | M |
| 10 | `FeedbackIngestionPanel.tsx`, `RepoGraphDrawer.tsx`, `SSEProgressRail.tsx`, `BYOKSettingsModal.tsx`, `MockCheckoutPanel.tsx` | §4.9–4.12. | M |
| 11 | Docs | `AGENTS.md` (Hard rules → "UI rubric (Paper & Ink light theme, semantic color only, mono for ids/paths/scores, `tabular-nums`): `docs/WORKSPACE_UI_UX_REDESIGN.md` + MASTER_PLAN §3"), `docs/MASTER_PLAN.md` §3 (record the chosen light theme, which §3 already allows), `docs/PROJECT_STATUS.md` (note the redesign). | S |
| 12 | Visual QA | `npm run dev` → `/workspace/demo-dub?entry=demo`: replay toast, lens `1/2/3` FLIP, select CL-01, resolve DG-02 (watch patch flash + readiness fill), open `[S-04]`, toggle Evidence overrides, open Ingest/RepoGraph/BYOK. Also check at 375px and 1440px, and with `prefers-reduced-motion`. | S |

Non-goals of this pass: no new dependencies (no Radix/Headless UI: native `<details>` and existing `useDialogBehavior` cover everything), no dark-mode toggle, no change to hooks, engine, types, API routes or SSE contracts, and no landing layout redesign.

### 5.2 Test contract map (must hold; ✓ = this spec keeps it)

**Suite `workspaceInteractions.test.tsx` (full shell on the demo snapshot)**

| ID | Contract | Where | How this design keeps it |
|---|---|---|---|
| C-1 | `getByText(/\bsignals\b/, { selector: 'header span' })` finds **exactly one** element, with text starting `24 signals` | App header | ✓ Meta sentence `<span>{n} signals · {m} accounts</span>`. The cluster header root becomes `<div>`. No other `header span` (handoff header, drawer headers) may contain the word "signals". |
| C-2 | `region "Prioritized opportunity queue"` with `li[data-cluster-id]` in rank order | Queue | ✓ Keep the `<section aria-label>`, `<ol>`, `<li data-cluster-id>` and the FLIP hook. |
| C-3 | `radiogroup "Strategy lens"`, radios `/Balanced/`, `/Stop Churn/`, `/Quick Wins/`; window keys `1/2/3`; ignored in inputs; no network on switch | Lens | ✓ Logic untouched; visuals only. |
| C-4 | Exact text `4 clusters` / `3 clusters` / `5 clusters` | Queue header | ✓ `<span>{n} clusters</span>`. |
| C-5 | In each queue `li`: exactly one element with text `/^#\d+$/` | Row line 1 | ✓ `<span>#1</span>`. Don't add another `#N` in the row. |
| C-6 | In each queue `li`: exactly one element with text `/^\d+\.\d{2}$/` | Row priority | ✓ Standalone `<span>1.84</span>`. The breakdown disclosure lives in main, not the queue. |
| C-7 | `getAllByText(/^Est\. E0 /)` within an `li`: exactly 1 (closed) or 2 (override open) | Row meta + Modules editor | ✓ One `EffortBadge` on the row, one in the Modules header. Keep the text `Est. E0 x.x` / `Verified E1 x.x`. No ancestor's full text may *start* with `Est. E0 ` (the regex is start-anchored only), so never make it the first item of the meta line or of the Modules header. |
| C-8 | Button `/Edit \/ Override/`; radios `Modules`/`Merge`/`Split`; labels `Add module path`, `Merge target cluster`, `New cluster title`, `Split destination`; buttons `Add`, `/Merge into CL-03/`, `/Split N signals out/`; `Remove {path}` | Override panel | ✓ All strings kept verbatim. |
| C-9 | Text `No modules mapped.`, `Leave at least one signal in CL-04.`; checkboxes named by signal id | Override panel | ✓ Kept. |
| C-10 | After merge: target row shows `+6` (5 chips max) and chips `[S-12]` on a newly split unselected row | Row chips | ✓ `MAX_CARD_CHIPS = 5` unchanged; chips render on **every** row, not only the selected one. |
| C-11 | Clicking the row's `heading level 3` selects the cluster; one `h3` per row | Row | ✓ `h3` stays inside the select `<button>`; the override panel adds no `h3`. |
| C-12 | `heading level 1` = selected cluster title (unique) | Chapter 1 | ✓ Only one `h1` in the page (none in the header). |
| C-13 | Selection is latched across lens switches | Shell | ✓ No logic change. |
| C-14 | No `radiogroup` other than gates has an `aria-label` ending in `?` | Global | ✓ Chapter nav uses buttons; new labels avoid `?`. |
| C-15 | Exact text `+ CL-04` after merge | Chapter 1 meta | ✓ `Merged <span>+ CL-04</span>`. |
| C-16 | `getByText('Self-Serve Reusable 7-Day Invite Links')` is unique | Contradiction | ✓ Queue row shows `Tension` with side labels in `title` only; options must not repeat side labels as standalone text. |
| C-17 | Side label `.closest('div').parentElement` contains that side's `[S-05]` chip | Contradiction | ✓ Structure prescribed in §4.4. |
| C-18 | `heading /Problem Statement/` → `.closest('div').parentElement` contains inline `[S-06]`; headings `/Explicit Scope & Non-Goals/`, `/Edge Cases & Failure Modes/`, `/Acceptance Criteria & Execution Contract/` exist, each unique | Spec | ✓ `SectionHeading` stays `div > h3` inside a section `div`. Shortened titles still match the regexes. |
| C-19 | `getByText(/^\d+%$/, { selector: 'span.font-mono' })` finds exactly one: the readiness total | Readiness bar | ✓ Only the total is a `span.font-mono` with `N%` text. Breakdown values use `dd`/`div`; the chapter nav shows no %. `ProgressBar showValue` appears only inside live SSE rails (not mounted in these tests). |
| C-20 | Exact `Agent Ready` present only at 100% | Readiness label | ✓ `Readiness` / `Agent Ready`. Do not use the exact string elsewhere. |
| C-21 | Exact `1/2 resolved` / `2/2 resolved` (unique) | Readiness bar | ✓ Moved from the gates heading to the bar; still one instance. |
| C-22 | `getByRole('radio', { name: /Select Option B/ })` checked; option arrow keys | Options | ✓ Radio button with the `aria-label` and `data-option-tier` kept. |
| C-23 | `radiogroup` named by the exact gate question, with 2 radios | Gates | ✓ Kept. |
| C-24 | Text `/Select Option A, B or C above to compile the architecture section/` when no option is selected | Spec §2 | ✓ Copy prefix kept. |
| C-25 | Gate radios remain after a decision (flip back and forth) | Gates | ✓ Decided gates stay fully rendered. |
| C-26 | Patched non-goal/criterion text is absent before resolving and unique after; its `li` has class `patched-line` and text `Patched via DG-0X`; DOM order: Scope heading < non-goal < Edge heading; Acceptance heading < criterion < `radiogroup "Handoff mode"` | Spec + handoff | ✓ No patch previews in gate tiles. Chapters stay in the order Decisions → Ship in one DOM. Class and tag text kept. |
| C-27 | Exact `1 Decision Gate unresolved`, `100% Agent Ready`; none of `/Decision Gates? unresolved/` at 100% | Handoff header | ✓ Kept. The readiness bar never says "unresolved". |
| C-28 | `getAllByText('.claude/specs/{slug}.md')` ≥ 1; `testid cli-command` contains the slug | Handoff | ✓ `MonoText` path in the header; `code[data-testid]` holds only the command (the `$` glyph is outside). |
| C-29 | Radios `/Hand Off to Engineer/`, `/Launch Coding Agent/`; `testid handoff-preview`; button exactly `Download {slug}-handoff.md`; button `/Preview .*{slug}\.md/` → `testid spec-preview` | Handoff | ✓ Via `aria-label`s (§4.6). Visible labels are substrings of the names (WCAG 2.5.3). |
| C-30 | `region "Pipeline replay"` only when `entryMode="demo"` | Replay toast | ✓ |
| C-31 | Texts `RepoGraph Snapshot Hit`, `24/24 Verbatim Quotes Verified`, `4 Clusters & 2 Contradictions Mapped`, `Deterministic Lens Ranking Ready` | Replay | ✓ `DEMO_STEPS` unchanged. |
| C-32 | Escape dismisses; `Skip` button dismisses; auto-completes at 2.5s | Replay | ✓ Logic unchanged. The toast must not trap focus or set `aria-modal`. |
| C-33 | Evidence: `dialog "Evidence"`; `[data-signal-span]` with `aria-pressed` + `<mark>` holding the exact quote; `testid transcript`; `[data-signal-card]` with the exact `“quote”` text; radio `/Active Cluster \(7\)/` checked; `Close panel`; `radiogroup "Segment for S-04"` → radio `/Default/`; `Reset Overrides`; `Score inclusion for S-04` (`aria-pressed`, text `Excluded`); label `Type for S-04` | Evidence drawer | ✓ All kept; override controls always rendered. |
| C-34 | Mount waits for `Checking Local Agent Bridge…` to disappear | Handoff | ✓ Text kept while `bridge === null`. |

**Suite `evidenceAndHandoff.test.tsx` (components in isolation)**

| ID | Contract | How kept |
|---|---|---|
| C-35 | `2 Decision Gates unresolved`, `100% Agent Ready` | ✓ header status strings |
| C-36 | `getAllByText(/\.claude\/specs\/invite-permissions\.md/)` ≥ 1 | ✓ header `MonoText` + caption |
| C-37 | Radio exactly `2. Hand Off to Engineer` | ✓ description via `aria-describedby`, not inside the name |
| C-38 | Button `Copy CLI Command` → after click, button named `Copied` | ✓ `aria-label` switches to `Copied` |
| C-39 | Buttons exactly `Launch via Local Agent Bridge`, `Write Spec Only (Dry Run)`; status text `Spec written (dry run).`, `/pid 4242/`; `role=alert` (single) with the error | ✓ |
| C-40 | Bridge disabled → no `Launch via Local Agent Bridge` button | ✓ |
| C-41 | `findByText(/ENABLE_LOCAL_AGENT_BRIDGE=true/)` resolves to **one** element that also contains `TARGET_REPO_DIR` | ✓ Plain-text `<p>`. **Do not wrap env names in `<code>`** (that creates a second match). |
| C-42 | `getAllByText('Coming Soon')` length 3; texts `Cursor Cloud Agents`, `GitHub Issue @claude / @copilot Trigger`, `Linear Agent Assignment` | ✓ `CONNECTORS` constant unchanged |
| C-43 | `link /Open Pre-Filled GitHub Issue/` with the href | ✓ |
| C-44 | Buttons `/Preview \.claude\/specs\/invite-permissions\.md/`, `/Download \.claude\/specs\/invite-permissions\.md/` (triggers `URL.createObjectURL`), `/Download invite-permissions-handoff\.md/`, `Copy Engineer Packet` | ✓ via `aria-label`s |
| C-45 | Drawer `dialog` named `Evidence` (in-shell) | ✓ |
| C-46 | Radios `/Active Cluster \(1\)/` (checked), `/All Signals \(3\)/`, `/Quarantined \(1\)/`; `Search evidence` filters by quote/source/author/id | ✓ labels unchanged |
| C-47 | Transcript text (minus `sup`) equals the buffer, even with overlaps; span click selects + scrolls card | ✓ `buildTranscript` unchanged; `sup` kept |
| C-48 | Text `Quote not found in buffer`; banner text `Unverified unique authors — deduped by text similarity` only when unverified | ✓ |
| C-49 | Button exactly `Locate S-01 in transcript` | ✓ `aria-label` (visible "Locate") |
| C-50 | Labels `Type for S-01`, `Add module to S-01`; buttons `Remove src/invites.ts from S-01`, `Score inclusion for S-01`, `/Reset Overrides/` (absent on cards without overrides); radio `/Default/` | ✓ |

**Suite `widgetsAndHooks.test.tsx`**

| ID | Contract | How kept |
|---|---|---|
| C-51 | Chip button named exactly `[S-04]` / `[S-07]`; click calls `onSelect` without bubbling; `renderTextWithCitations` returns plain text if no tokens and renders exactly the chip buttons otherwise | ✓ type dot `aria-hidden`; no extra buttons |
| C-52 | `role=tooltip` absent until hover/focus; contains the quote; shows `Quarantined` for unverified | ✓ |
| C-53 | Texts `α=0.5`, `α=0.0`, `α=1.5` present | ✓ mounted; visually revealed on hover/focus |
| C-54 | Replay: step texts, `Skip`, Escape once, 2.5s completion | ✓ |
| C-55 | Error rail: button `/Configure BYOK Key/`; no `Retry` when not retryable | ✓ |

**Other suites** (`complianceAudit`, `billingRoutes`, `pipelinesAndBridge`, engine/db/llm/repo/payments/crypto/demo data, 12 suites): unaffected because they don't render UI. `complianceAudit` scans `src/**` source text, so the redesign must not introduce `localStorage`, `console.`, `git clone` strings in UI copy outside the existing allowance, `exec(`, `shell: true`, or Stripe imports. Use `try { sessionStorage } catch {}` patterns only if a future per-tab UI preference is needed (none is required by this spec).

### 5.3 Guardrails for the implementer

- **Never unmount to hide.** Anything referenced in §5.2 stays in the DOM. Use opacity, `line-clamp`, or a disclosure that *adds* content (Show details, Breakdown, Why this ranks) only for content no test depends on.
- **When you shorten a visible label, move the old name into `aria-label` only if the visible text is a substring of it.** Otherwise keep the visible text.
- **Watch for duplicate text.** C-16, C-19, C-20, C-21, C-26, C-27, C-41 are "exactly one" queries. Before adding any new copy, grep the tests for the string.
- **No new dependencies; no type or engine edits.** All derived values in this spec (counts, `resolved/total`, lens description, α, fingerprint in `title`) come from existing props.
- **Keyboard parity:** lens `1/2/3`, radiogroup arrows (lens, options, gates, segmented), Escape stacks (popover → drawer → modal; replay Esc), focus trap/restore. All of these stay in the existing hooks and handlers.
- **Reduced motion** is already global; the new `toast-in` and drawer fade inherit it.

### 5.4 Interim effect on the landing page

The token flip is global, so the landing page turns light too. Landing components mostly use semantic tokens (`bg-canvas`, `bg-surface`, `text-fg*`: ~21 call sites), so they stay legible. Step 3's sweep fixes the few hardcoded dark-only classes (`landing/ThreePathOnboarding.tsx`, `LandingHeader.tsx`, `PipelineArchitecturePreview.tsx`, `modals/PrivateRepoPickerModal.tsx`). This is a coherent but unpolished light landing until its dedicated redesign pass. The alternative, scoping light tokens to the workspace via a `data-theme` wrapper, would double the token surface and is not recommended.

### 5.5 Definition of done

1. `npm run lint && npx tsc --noEmit && npm test && npm run build` pass: all 15 suites, and the 147 tests, unchanged in count.
2. No test file edited, except where §5.2 is consciously renegotiated. If that happens, record the change in the PR description.
3. Visual QA checklist (§5.1 step 12) done in a real browser at 375 / 1024 / 1440px.
4. Axe spot-check on `/workspace/demo-dub`: no contrast failures (tokens are pre-validated in §2.2), all controls named.
5. `AGENTS.md`, `MASTER_PLAN.md` §3 and `PROJECT_STATUS.md` updated (step 11).
