# SignalSpec

**A codebase-aware product decision and spec compiler.** SignalSpec ingests raw customer feedback, deterministically prioritizes what to build next, proposes 2–3 engineering solution paths grounded in your *actual* repo files, and lets you either **launch a coding agent** (Claude Code) or **hand an execution-ready ticket to an engineer**.

> Full product + engineering specification: [`docs/MASTER_PLAN.md`](docs/MASTER_PLAN.md) · Current status & open items: [`docs/PROJECT_STATUS.md`](docs/PROJECT_STATUS.md) · Agent/contributor guide: [`CLAUDE.md`](CLAUDE.md)

## Why it exists

AI coding agents made writing code cheap; the bottleneck moved upstream:

1. **Noise → Decision** — founders drown in unstructured feedback and guess what to build.
2. **Decision → Execution** — vague requests handed to agents/engineers without codebase constraints cause drift and rework.

SignalSpec is the *feasibility & decision layer* between raw customer evidence and verified engineering execution. ICP: technical founders and lean product-engineering teams (2–20 people) already using Claude Code / Cursor.

## Pipeline

```
Stage 0  Index repo (zero git clone, 3-tier token-budgeted map)      POST /api/repos/index   (SSE)
Stage 1  Store feedback once (90-day retention)                      POST /api/projects/[id]/feedback
         Incremental 15-min background processing (saved key / Pro)   POST /api/internal/ingest-tick
         Interactive run / full issue rebuild                        POST /api/signals/run | /api/projects/[id]/rebuild (SSE)
Stage 2  Incrementally assign / cluster issues & contradictions
Stage 3  Deterministic prioritization (Strategy Lenses, E0 effort)   pure client+server math
         "Since your last visit" change summary                      POST /api/projects/[id]/visit
Stage 4  On-demand 2–3 solution options, file paths verified         POST /api/clusters/[id]/solve (SSE)
Stage 5  Interactive spec compiler (Decision Gates → Readiness %)    pure client
         → Dual handoff: coding-agent CLI / engineer packet
```

Key invariants: LLMs never compute scores or quote offsets (deterministic code does); every quote must be an exact substring of the scrubbed input; every cited file path must exist in the repo manifest (or be tagged `[NEW FILE]`); private source code is never persisted.

## Entry paths & routes

- **Sign in with GitHub → multi-repo projects (`/projects`)**: authenticate with the GitHub App (`/api/auth/github/login`), create a project grouping up to 5 repositories (`oauth` or public URLs), index each repo, ingest customer feedback at the project level, triage prioritized issues across repos, and solve into per-repo specs and GitHub issues.
- **Paste feedback (`/`, no sign-in, no key)**: the landing TryBox creates an anonymous project (24 h, claimed on GitHub sign-in), ranks issues with hosted AI and writes one free spec. See [`docs/ONBOARDING_AND_MONETIZATION.md`](docs/ONBOARDING_AND_MONETIZATION.md).
- **Demo project (`/projects/demo-dub?entry=demo`)**: pre-indexed `dubinc/dub` workspace with zero sign-in or API keys required, with a 3-step guided tour (legacy `/workspace/[id]` links redirect to `/projects/[id]`).

| Route | Purpose |
| :-- | :-- |
| `/` | Landing page: TryBox (paste feedback), demo entry, pricing |
| `/projects` | Redirects to most recent project, or creates first project |
| `/projects/[projectId]` | Project overview, setup checklist, prioritized issues rail |
| `/projects/[projectId]/issues/[issueId]` | 4-chapter issue detail (Issue → Approach → Decisions → Ship) |
| `/settings` | Plan, spec credits, Stripe portal link, own-key settings |
| `/billing/checkout`, `/billing/return` | Stripe Checkout redirect and payment confirmation |

**Pricing:** Free (3 specs/month, 1 project, public repos), Pro ($29/mo: 100 specs, private repos, unlimited projects, background ingestion, one-click handoff) and $10 packs of 50 extra specs, all on hosted AI (server Vertex via ADC). **BYOK is always free and never metered.** Payments use Stripe Checkout in test mode only (no SDK, no webhook).

BYOK = bring your own Anthropic / Gemini / OpenAI key, kept in browser `sessionStorage` per request by default; signed-in users can opt in to save an encrypted key (AES-256-GCM at rest) for 15-minute background ingestion. Consumer `claude.ai` OAuth tokens are never accepted.

## Tech stack

Next.js 15 (App Router, `output: 'standalone'`) · React 19 · TypeScript strict · Tailwind · Vercel AI SDK (`ai`, `@ai-sdk/anthropic|google|openai`) · Zod · Cloud Firestore (`(default)` DB) · Vitest + Testing Library · Docker (`node:22-alpine`) on Google Cloud Run.

## Repository layout

```
src/
  app/                  layout, landing page, projects/** routes, api/* routes
  components/           ui/ (design system), landing/, projects/, workspace/, evidence/, handoff/, modals/
  hooks/                useProjects, useWorkspaceState, useSSEStream, useBYOKKeys
  data/                 demoDubWorkspace.ts (demo fixture)
  types/signalspec.ts   frozen shared domain, SSE and Firestore contracts
  lib/
    constants.ts        lens weights, effort brackets, readiness weights, limits
    engine/             deduper, verifier, scorer, pathVerifier, compiler, repoPaths, repoSuggester (pure, deterministic)
    repo/               tierSelector, github (REST+GraphQL), local
    llm/                structuredClient (BYOK), prompts (XML fencing), sse
    db/firestore.ts     persistence, tenant isolation, rate limits
    security/crypto.ts  AES-256-GCM cookies, SSRF validation, redaction
scripts/seed-demo.ts    seeds the demo workspace
docs/                   MASTER_PLAN.md, PROJECT_STATUS.md
.github/workflows/      ci.yml, deploy.yml, terraform.yml (WIF-based CI/CD)
infra/terraform/        GCP infra (Cloud Run, Firestore, Artifact Registry, IAM/WIF)
Dockerfile, deploy.sh, DEPLOYMENT.md, SECURITY_AUDIT.md, .env.example
```

## Local development

```bash
npm install
npm run dev          # http://localhost:3000 — click Path A, no keys needed
npm run lint && npm run typecheck && npm test && npm run build
```

Copy `.env.example` to `.env.local` for Firestore/GitHub/session settings. For the optional dev-only Local Agent Bridge set `ENABLE_LOCAL_AGENT_BRIDGE=true` and `TARGET_REPO_DIR` (never in production).

## Deployment

Terraform (`infra/terraform/`) and GitHub Actions CI/CD (`.github/workflows/`) deploy to Cloud Run in `asia-south1` (Mumbai) using keyless Workload Identity Federation (WIF). `deploy.sh` remains available as a manual CLI fallback; see [`DEPLOYMENT.md`](DEPLOYMENT.md). Security/spec audit: [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md).

## Non-goals

No live payments: Stripe runs in test mode only. No cloud sandboxes for agents — SignalSpec is a control plane, not an executor.
