> **Superseded by [`ONBOARDING_AND_MONETIZATION.md`](ONBOARDING_AND_MONETIZATION.md) (2026-12-19).**

# Vertex AI + Mock Paid Entitlement — Implementation Plan

Status: planned 2026-12-16. Scope: (1) GCP budget alert, (2) Vertex AI provider via ADC, (3) server-enforced mock-payment entitlement gating `provider === "vertex"`.

## 0. Decisions

| Topic | Decision | Why |
|---|---|---|
| Budget alert | **Created via `gcloud`** (not Terraform) | The CI deployer SA has no billing-account role; a Terraform `google_billing_budget` would fail in `terraform.yml`. The user is `roles/billing.admin`. |
| Vertex SDK | `@ai-sdk/google-vertex@2.2.27` (exact pin) | Only 2.x matches `ai@4` (`LanguageModelV1`); 2.2.27 depends on exactly our `@ai-sdk/google@1.2.22` / `@ai-sdk/anthropic@1.2.12`. |
| Vertex location | `us-central1` (env `GOOGLE_VERTEX_LOCATION`) | All Gemini 2.5 models are served there; 2.2.x builds `https://{location}-aiplatform.googleapis.com`, so `global` would produce a bad host. Cloud Run stays in `asia-south1`. |
| Vertex auth | ADC (Cloud Run runtime SA `signalspec-runtime`) | No user key; `google-auth-library` picks up the metadata server. Locally: `gcloud auth application-default login`. |
| Entitlement store | AES-256-GCM `HttpOnly`, `SameSite=Lax`, `Secure`-in-prod cookie (existing `encryptPayload`/`buildCookieOptions`), 30-day TTL | Stateless, consistent with existing session cookies. No Firestore record (keeps diff minimal; "and/or" in brief). |
| Test card | Only `4242 0042 4242 4242` (spaces/dashes stripped); expiry `MM/YY` not in the past; CVC 3 digits | Luhn-valid synthetic number. Wrong number → **402 `CARD_DECLINED`**; malformed → **400 `INVALID_PAYMENT_DETAILS`**. The number is **not** displayed in the UI. |
| Unpaid Vertex | `resolveLLMExecutionContext` throws `VertexPaymentRequiredError` → **402 `VERTEX_PAYMENT_REQUIRED`** in all 3 LLM routes | Server-side enforcement; client gating is cosmetic only. |
| Compliance | Keep the Stripe/`paywall`/`createCheckoutSession` ban; new code avoids those identifiers. Add a new compliance test for the mock flow. Reword AGENTS.md rule. | Preserve every other invariant. |

## 1. GCP budget (DONE by Opus)

`billingAccounts/01B848-8E32CB-2815E3/budgets/10829a81-6645-40ab-9386-9db0a8d211c3` — "signalspec-prod monthly budget", 10 USD/month, filter `projects/signalspec-prod` only, thresholds 50% / 90% / 100% current + 100% forecasted, default email to billing admins. `billingbudgets.googleapis.com` enabled on `signalspec-prod`. The pre-existing account-wide "$0.01 Monthly Budget Alert" was left untouched.

## 2. File-by-file changes

### Dependencies
- `package.json`: add `"@ai-sdk/google-vertex": "2.2.27"` (`npm install @ai-sdk/google-vertex@2.2.27 --save-exact`).

### Contracts
- `src/types/signalspec.ts`
  - `LLMProviderId = "anthropic" | "google" | "openai" | "vertex"`.
  - Add `VertexEntitlementPayload { entitlementId: string; plan: "vertex_mock"; issuedAt: number; expiresAt: number }` (next to `AnonSessionPayload`).
  - Add `VertexEntitlementStatus { vertexEntitled: boolean; expiresAt?: number }` (API response).
- `src/lib/constants.ts`
  - `DEFAULT_PROVIDER_MODELS.vertex = { provider: "vertex", label: "Vertex AI", fast: "gemini-2.5-flash", deep: "gemini-2.5-pro" }`.
  - `SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE = "signalspec_vertex_entitlement"`, `VERTEX_ENTITLEMENT_TTL_MS = 30 * 24 * 60 * 60 * 1000`.
  - (Test card constant lives server-only in `src/lib/payments/mockCheckout.ts`, not `constants.ts`, so it never ships in the client bundle.)
  - `VERTEX_DEFAULT_LOCATION = "us-central1"`.

### Server
- `src/lib/security/crypto.ts` — add, mirroring the anon-session helpers:
  - `createVertexEntitlementPayload()` (`ent_` + 16 random bytes hex, TTL from constants),
  - `readVertexEntitlement(req): VertexEntitlementPayload | null` (decrypt, shape-validate, reject expired),
  - `writeVertexEntitlementCookie(res, payload)` (maxAge = remaining seconds, `buildCookieOptions`).
- `src/lib/payments/mockCheckout.ts` (new, pure, no `node:*`): `verifyMockCard(input: { cardNumber: unknown; expiry: unknown; cvc: unknown }, now = new Date())` → `{ ok: true } | { ok: false; status: 400 | 402; code: "INVALID_PAYMENT_DETAILS" | "CARD_DECLINED"; error: string }`.
  - Normalize number by removing `[\s-]`; require `^\d{12,19}$` and Luhn-valid else 400; must equal the server-only `TEST_CARD_NUMBER` else 402 "Card declined. This is a test-mode checkout and only the SignalSpec test card is accepted."
  - Expiry `^(0[1-9]|1[0-2])\s*/\s*(\d{2})$`; reject if end of that month < `now` (400). CVC `^\d{3}$` (400).
  - Error messages must never echo the submitted values.
- `src/app/api/billing/mock-checkout/route.ts` (new): `POST`, `dynamic = "force-dynamic"`. Parse JSON (400 on bad JSON, body must be an object), `verifyMockCard`, on failure return `{ error, code }` with its status. On success `writeVertexEntitlementCookie` and return `VertexEntitlementStatus` `{ vertexEntitled: true, expiresAt }`. Set `Cache-Control: no-store`. No persistence, no logging, never include card fields in any response.
- `src/app/api/billing/entitlement/route.ts` (new): `GET` → `{ vertexEntitled, expiresAt? }` from `readVertexEntitlement`; `no-store`.
- `src/lib/llm/structuredClient.ts`
  - Import `createVertex` from `@ai-sdk/google-vertex`, `readVertexEntitlement` from crypto.
  - New `VertexPaymentRequiredError` (`status = 402`, `code = "VERTEX_PAYMENT_REQUIRED"`, message: "Vertex AI is a paid feature. Complete the test-mode checkout in LLM Settings to unlock it.").
  - In `resolveLLMExecutionContext`, **after** the consumer-OAuth guard and **before** the BYOK-key branch: if `rawProvider === "vertex"` → if `!readVertexEntitlement(req)` throw `VertexPaymentRequiredError`; else return `{ provider: "vertex", apiKey: "", modelFast: rawModelFast || defaults.fast, modelDeep: rawModelDeep || defaults.deep, usedFallbackKey: false }`. Any `X-LLM-Api-Key` sent with vertex is ignored.
  - `isValidProviderId` stays limited to the 3 key-based providers (vertex is only reachable via the gated branch). Do not change `inferProviderFromKey`.
  - `createLanguageModel` `case "vertex"`: `createVertex({ project: process.env.GOOGLE_VERTEX_PROJECT || process.env.GOOGLE_CLOUD_PROJECT, location: process.env.GOOGLE_VERTEX_LOCATION || VERTEX_DEFAULT_LOCATION })(modelId)`.
  - Update header doc comment.
- `src/app/api/signals/run/route.ts`, `src/app/api/clusters/[id]/solve/route.ts`, `src/app/api/repos/index/route.ts`: in the existing `resolveLLMExecutionContext` catch, add `if (err instanceof VertexPaymentRequiredError) return NextResponse.json({ error: err.message, code: err.code }, { status: 402 });` matching the existing branches.

### Client
- `src/hooks/useBYOKKeys.ts`
  - `parseSettings` / `saveSettings`: accept a settings object with `provider === "vertex"` and no `apiKey`/passcode; for vertex store `apiKey: ""` (drop any key).
  - `buildHeadersFromSettings`: for vertex send `X-LLM-Provider: vertex` (+ model overrides), no API key header.
  - Return `hasActiveKey: Boolean(settings?.apiKey) || settings?.provider === "vertex"` (so `LandingHeader` / `WorkspaceShell` treat Vertex as configured). Verify those two consumers render sensibly (they show `settings.provider` label).
- `src/hooks/useVertexEntitlement.ts` (new; export from `src/hooks/index.ts`): `{ status: 'loading' | 'entitled' | 'unpaid' | 'error', expiresAt?, refresh(), checkout({cardNumber, expiry, cvc}) → Promise<{ ok: true } | { ok: false; error: string }> }` using `fetch('/api/billing/entitlement' | '/api/billing/mock-checkout', { credentials: 'same-origin' })`. Nothing written to any storage.
- `src/components/modals/MockCheckoutPanel.tsx` (new) — rendered by `BYOKSettingsModal` when provider is `vertex`:
  - Entitled: emerald semantic badge "Vertex AI unlocked", `expires <mono tabular-nums date>`.
  - Unpaid: amber "TEST MODE · simulated payment — no real charge, no card data stored" notice; three `Input mono` fields (card number `inputMode="numeric"` `autoComplete="off"`, expiry `MM/YY`, CVC `type="password"` maxLength 3), button "Pay (test mode)"; error line in `text-rose-300 role="alert"`. Clear card/expiry/CVC state after every submit (success or failure). Use existing `Button`, `Input`, `Badge` UI primitives and token classes (`text-fg-muted`, `text-fg-subtle`, etc.) exactly like the existing modal.
- `src/components/modals/BYOKSettingsModal.tsx`
  - `PROVIDER_ORDER` adds `'vertex'`; `KEY_PLACEHOLDERS` gets a vertex entry (unused) or switch to `Partial`.
  - When `provider === 'vertex'`: hide API key + passcode inputs and the claude.ai note; show `MockCheckoutPanel`; keep fast/deep model inputs; `canSave` = entitled.
  - Copy update: description mentions "Vertex AI is a paid option (test mode)".
- `src/components/workspace/SSEProgressRail.tsx`: show the existing "Configure BYOK Key" button also when `error.code === 'VERTEX_PAYMENT_REQUIRED'` (label "Unlock Vertex AI").
- `src/hooks/useSSEStream.ts` `codeFrom`: add `if (status === 402) return 'VERTEX_PAYMENT_REQUIRED';`.

### Infra
- `infra/terraform/apis.tf`: add `"aiplatform.googleapis.com"`, `"billingbudgets.googleapis.com"`.
- `infra/terraform/iam_wif.tf`: `runtime_roles` add `"roles/aiplatform.user"`.
- `infra/terraform/variables.tf`: `variable "vertex_location" { type = string, default = "us-central1" }`.
- `infra/terraform/cloud_run.tf`: env `GOOGLE_VERTEX_PROJECT = var.project_id`, `GOOGLE_VERTEX_LOCATION = var.vertex_location`.
- `deploy.sh`: append `GOOGLE_VERTEX_PROJECT=${PROJECT_ID},GOOGLE_VERTEX_LOCATION=us-central1` to `ENV_VARS` (it uses `--set-env-vars`, which would otherwise wipe them), and add the `roles/aiplatform.user` grant + `aiplatform.googleapis.com` enablement if the script grants roles / enables APIs.
- `.env.example` (if present): document `GOOGLE_VERTEX_PROJECT`, `GOOGLE_VERTEX_LOCATION`.

### Docs / rules
- `AGENTS.md`: replace "No billing/paywall code." with "No real payment processors (no Stripe SDK / checkout sessions) and no paywall on BYOK providers. The only paid gate is the server-enforced **mock** Vertex AI entitlement (test card, encrypted cookie) — see `docs/VERTEX_PAYMENT_PLAN.md`. Card data is never persisted or logged."
- `docs/MASTER_PLAN.md` env-var table + `docs/PROJECT_STATUS.md`: add Vertex env vars, `/api/billing/*` routes, budget id.

### Tests
- `src/lib/payments/__tests__/mockCheckout.test.ts`: accepts `4242 0042 4242 4242`, `4242-0042-4242-4242`, `4242004242424242`; rejects `4242 4242 4242 4242` (402 CARD_DECLINED), non-Luhn (400), past expiry, bad month, 2-/4-digit CVC (400); error strings never contain the submitted digits.
- `src/lib/llm/__tests__/structuredClient.test.ts`: `X-LLM-Provider: vertex` without cookie → `VertexPaymentRequiredError` (status 402); with valid encrypted cookie → ctx `{ provider: "vertex", apiKey: "" }` with Vertex defaults; expired/tampered cookie → 402; BYOK anthropic/google/openai unchanged (no cookie needed).
- `src/app/api/__tests__/` (new `billingRoutes.test.ts` or extend existing): POST mock-checkout good card → 200 + cookie `httpOnly`, `sameSite: lax`, `secure` under `NODE_ENV=production`, value starts `v1.` and contains none of the card digits; bad card → 402, no `set-cookie`; GET entitlement reflects cookie. One LLM route (e.g. `/api/signals/run` or `/api/repos/index`) returns 402 for unpaid vertex.
- `src/lib/security/__tests__/complianceAudit.test.ts` Domain 5: keep the Stripe/paywall regex unchanged; rename test title to "…ZERO real payment processor / Stripe / paywall code"; add a test: files under `app/api/billing/**` and `lib/payments/**` import nothing from `@/lib/db/*` or `@google-cloud/firestore`, contain no `console.`/`localStorage`, and the `/api/billing/mock-checkout` response body and cookie never contain the card number, expiry, or CVC. Update the file-header comment (item 5).
- `src/components/modals/__tests__/widgetsAndHooks.test.tsx`: useBYOKKeys saves vertex settings without a key and builds `X-LLM-Provider: vertex` headers with no `X-LLM-Api-Key`.

## 3. Acceptance criteria
1. `npm run lint && npx tsc --noEmit && npm test && npm run build` all pass.
2. `terraform fmt -check -recursive infra/terraform` passes (and `terraform validate` if `terraform init -backend=false` works offline).
3. Unpaid `provider=vertex` requests → HTTP 402 `VERTEX_PAYMENT_REQUIRED` from all three LLM routes; paid → Vertex model built with ADC.
4. Only `4242 0042 4242 4242` (any spacing/dashes) + future `MM/YY` + 3-digit CVC unlocks; others rejected with clear 402/400.
5. No card data in any storage, log, response, or cookie; zero `console.*`, zero `localStorage`, zero `git clone`/`shell: true`; `src/lib/engine/*` untouched; `next.config.ts` unchanged.
6. BYOK Anthropic / Gemini AI Studio / OpenAI and demo-passcode flows unchanged.

## 4. Remaining deploy steps (after merge)
1. `terraform -chdir=infra/terraform apply` (CI `terraform.yml`) — enables `aiplatform`/`billingbudgets` APIs, grants `roles/aiplatform.user`, adds Vertex env vars.
2. Deploy the image (CI `deploy.yml`).
3. Smoke: `/api/billing/entitlement` → `{ vertexEntitled: false }`; checkout with test card; run a pipeline with Vertex.
