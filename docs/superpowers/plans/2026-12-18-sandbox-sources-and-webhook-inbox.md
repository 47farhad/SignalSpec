# Sandbox Connected Sources & Webhook Inbox Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a pluggable "Connected Sources" sandbox connector (Intercom, Slack, Zendesk) and a real `POST /api/webhooks/feedback/[workspaceId]` webhook receiver + simulator backed by a tenant-isolated workspace inbox, feeding normalized `StructuredFeedbackRow[]` directly into the existing Stage 1–2 SSE pipeline (`POST /api/signals/run`).

**Architecture:** All upstream sources implement a single `FeedbackSourceAdapter` interface that normalizes external events into `InboxFeedbackItem` docs stored under `workspaces/{workspaceId}/inbox/{itemId}` with deterministic deduplication (`sha256(provider:externalId)`). Both one-click sandbox channel syncs (`POST /api/sources/sync`) and real HTTP webhook calls (`POST /api/webhooks/feedback/[workspaceId]`) write to the same inbox; clicking "Ingest inbox" converts unread items into `StructuredFeedbackRow[]` and invokes the existing `POST /api/signals/run` SSE pipeline unchanged. GitHub Issues is intentionally excluded as an input source to avoid a read/write loop with SignalSpec's GitHub Issue handoff output.

**Tech Stack:** Next.js 15 (App Router), React 19, TypeScript (strict), Zod, Cloud Firestore (`(default)` DB with local in-memory fallback), Vitest + Testing Library, Tailwind CSS (Paper & Ink light theme).

**Spec:** User requirements from this session (Option 1 + Option 2) constrained by `AGENTS.md`, `docs/MASTER_PLAN.md`, and `docs/WORKSPACE_UI_UX_REDESIGN.md`.

## Global Constraints

- Shared types live in `src/types/signalspec.ts` and constants in `src/lib/constants.ts`; zero external imports in `src/lib/constants.ts`.
- Zero `console.*`, zero `localStorage`, zero `git clone`, zero `shell: true` anywhere in `src/` (enforced by `src/lib/security/__tests__/complianceAudit.test.ts`).
- `src/lib/engine/*` stays pure and deterministic (no `node:*` imports).
- All Firestore reads/writes must enforce `getWorkspaceWithAccessCheck` (owner GitHub ID or anon session cookie + 24h lazy expiry); `demo-dub` (`ownerType === "demo"`) is strictly read-only for mutations.
- Incoming webhook/source text must pass `redactSecrets()` before persistence and stay within `STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES` (150 KB) when submitted to `/api/signals/run`.
- UI must follow the Paper & Ink light theme (`bg-canvas`, `bg-surface`, `bg-surface-sunken`, semantic color only, `MonoText` for IDs/paths/endpoints, `tabular-nums` for counts/bytes) and clearly label simulated connectors as `Sandbox`.
- Final verification gate: `npm run lint && npx tsc --noEmit && npm test && npm run build`.

## Review Focus

- **Duplicate sync / webhook replay:** Re-syncing the same sandbox channel or posting the same `provider + externalId` twice must be idempotent (`skippedDuplicates` incremented, no duplicate inbox rows). -> Pinned in Task 2 & Task 3 tests.
- **Cross-tenant & demo write isolation:** Another user or unauthenticated caller posting to `/api/sources/sync`, `/api/workspaces/[id]/inbox`, or `/api/webhooks/feedback/[workspaceId]` (without a valid owner session or workspace webhook token) must get `403`, and mutating `demo-dub` must get `403`. -> Pinned in Task 2 & Task 4 tests.
- **150 KB payload ceiling overflow:** Selecting/accumulating inbox items whose serialized payload exceeds `STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES` must disable submission in the UI with a clear byte-gauge warning, and individual webhook payloads exceeding `INBOX_LIMITS.MAX_ITEM_TEXT_BYTES` must return `413`. -> Pinned in Task 4 & Task 6 tests.
- **Secret leakage in incoming webhook payloads:** A simulated or external webhook containing an API key (e.g. `sk-ant-...` or `ghp_...`) must be redacted via `redactSecrets()` before being persisted to Firestore or echoed back. -> Pinned in Task 3 & Task 4 tests.
- **Read-only demo inspectability:** Opening the `Sources` tab on `/workspace/demo-dub` must let reviewers inspect the sandbox channels and webhook endpoint without crashing or issuing failing write calls, while keeping Sync / Simulate / Ingest buttons disabled with the read-only explanation. -> Pinned in Task 6 tests.

---

## File Structure

| File | Action | Responsibility |
| :--- | :--- | :--- |
| `src/types/signalspec.ts` | Modify | Add `FeedbackSourceProvider`, `FeedbackSourceChannel`, `InboxFeedbackItem`, `WebhookIngestRequest`, `SourceSyncRequest`, `SourceSyncResponse`, `WorkspaceInboxResponse`. |
| `src/lib/constants.ts` | Modify | Add `FIRESTORE_COLLECTIONS.INBOX` and `INBOX_LIMITS`. |
| `src/lib/sources/sandboxFixtures.ts` | Create | Curated multi-channel SaaS feedback fixtures (Intercom, Slack, Zendesk) + webhook simulator presets (zero PII/secrets, zero GitHub Issues). |
| `src/lib/sources/adapters.ts` | Create | `FeedbackSourceAdapter` interface, sandbox adapter registry (`listFeedbackChannels`, `syncSandboxChannels`, `normalizeWebhookEvent`), and pure `inboxItemsToStructuredRows` helper. |
| `src/lib/sources/__tests__/adapters.test.ts` | Create | Unit tests for adapter registry, channel fetching, webhook normalization, and row conversion. |
| `src/lib/db/firestore.ts` | Modify | Add `upsertInboxItems`, `listInboxItems`, `markInboxItemsConsumed`, `clearInboxItems`; include `INBOX` subcollection in `deleteProject`. |
| `src/lib/db/__tests__/inboxPersistence.test.ts` | Create | Unit tests for inbox upsert idempotency, tenant isolation, demo write rejection, secret redaction, capacity cap, consume, and clear. |
| `src/app/api/sources/channels/route.ts` | Create | `GET /api/sources/channels` returning available sandbox channels. |
| `src/app/api/sources/sync/route.ts` | Create | `POST /api/sources/sync` syncing selected sandbox channels into workspace inbox. |
| `src/app/api/workspaces/[id]/inbox/route.ts` | Create | `GET` / `DELETE` / `PATCH` (mark consumed) for workspace inbox items. |
| `src/app/api/webhooks/feedback/[workspaceId]/route.ts` | Create | `POST /api/webhooks/feedback/[workspaceId]` real webhook receiver (session cookie OR HMAC webhook token, Zod validation, redaction, idempotent upsert). |
| `src/app/api/__tests__/sourcesAndWebhook.test.ts` | Create | Route-level tests covering all 4 endpoints, auth/tenant boundaries, duplicate replay, redaction, and 413 payload limits. |
| `src/hooks/useFeedbackInbox.ts` | Create | Client state hook wrapping channel listing, inbox fetch, sync, webhook simulation, mark-consumed, and clear. |
| `src/components/workspace/FeedbackSourcesTab.tsx` | Create | Paper & Ink UI for Connected Sources (Sandbox), Webhook Simulator, and Workspace Inbox preview. |
| `src/components/workspace/FeedbackIngestionPanel.tsx` | Modify | Add `'sources'` tab (default tab) alongside `'paste'` and `'csv'`, wiring `FeedbackSourcesTab` and shared byte gauge / submit button. |
| `src/components/workspace/WorkspaceShell.tsx` | Modify | Wire `useFeedbackInbox`, show unread inbox count badge on the header "Ingest feedback" button, and mark consumed inbox items after `stage_2` completes. |
| `src/components/workspace/__tests__/feedbackSources.test.tsx` | Create | Component tests for channel sync, webhook simulator POST, inbox ingestion, 150 KB cap, and demo read-only behavior. |

---

### Task 1: Shared Types & Constants

**Files:**
- Modify: `src/types/signalspec.ts` (append new section before end of file)
- Modify: `src/lib/constants.ts:399-409`

**Interfaces:**
- Produces (in `src/types/signalspec.ts`):
  - `export type FeedbackSourceProvider = "intercom" | "slack" | "zendesk" | "discord";`
  - `export interface FeedbackSourceChannel { id: string; provider: FeedbackSourceProvider; channelName: string; description: string; mode: "sandbox"; itemCount: number; enterpriseCount: number; }`
  - `export interface InboxFeedbackItem { id: string; workspaceId: string; provider: FeedbackSourceProvider; externalId: string; channelName: string; text: string; authorId: string | null; segment: SignalSegment; sourceLabel: string; receivedAt: string; consumedByRunId: string | null; }`
  - `export interface WebhookIngestRequest { provider: FeedbackSourceProvider; externalId?: string; channelName?: string; text: string; authorId?: string | null; segment?: SignalSegment; }`
  - `export interface SourceSyncRequest { workspaceId: string; sourceIds: string[]; }`
  - `export interface SourceSyncResponse { syncedCount: number; skippedDuplicates: number; items: InboxFeedbackItem[]; rows: StructuredFeedbackRow[]; }`
  - `export interface WorkspaceInboxResponse { items: InboxFeedbackItem[]; unreadCount: number; webhookToken: string | null; }`
- Produces (in `src/lib/constants.ts`):
  - `FIRESTORE_COLLECTIONS.INBOX = "inbox"`
  - `export const INBOX_LIMITS = { MAX_ITEMS_PER_WORKSPACE: 100, MAX_ITEM_TEXT_BYTES: 8_192 } as const;`

- [ ] **Step 1: Add the types to `src/types/signalspec.ts`**

Add the 7 exported types above under a new `// Sandbox Connected Sources & Workspace Inbox` section. Ensure `FeedbackSourceProvider` does **not** include `"github"` (explicitly avoiding reading from GitHub Issues).

- [ ] **Step 2: Add `INBOX` collection and `INBOX_LIMITS` to `src/lib/constants.ts`**

Add `INBOX: "inbox"` to `FIRESTORE_COLLECTIONS` and export `INBOX_LIMITS` with `MAX_ITEMS_PER_WORKSPACE: 100` and `MAX_ITEM_TEXT_BYTES: 8_192`.

- [ ] **Step 3: Verify typecheck and existing tests pass**

Run: `npx tsc --noEmit && npm test -- src/lib/security/__tests__/complianceAudit.test.ts`
Expected: PASS (0 type errors, compliance audit green).

- [ ] **Step 4: Commit**

```bash
git add src/types/signalspec.ts src/lib/constants.ts
git commit -m "feat: add shared types and limits for sandbox sources and workspace inbox"
```

---

### Task 2: Sandbox Fixtures & Pluggable `FeedbackSourceAdapter` Layer

**Files:**
- Create: `src/lib/sources/sandboxFixtures.ts`
- Create: `src/lib/sources/adapters.ts`
- Test: `src/lib/sources/__tests__/adapters.test.ts`

**Interfaces:**
- Consumes: `FeedbackSourceProvider`, `FeedbackSourceChannel`, `InboxFeedbackItem`, `StructuredFeedbackRow`, `WebhookIngestRequest`, `SignalSegment` from `@/types/signalspec`.
- Produces (in `src/lib/sources/adapters.ts`):
  - `export interface NormalizedSourceEvent { provider: FeedbackSourceProvider; externalId: string; channelName: string; text: string; authorId: string | null; segment: SignalSegment; sourceLabel: string; }`
  - `export interface FeedbackSourceAdapter { readonly provider: FeedbackSourceProvider; readonly mode: "sandbox" | "live"; listChannels(): FeedbackSourceChannel[]; fetchChannelEvents(channelId: string): Promise<NormalizedSourceEvent[]>; normalizeWebhookPayload(payload: WebhookIngestRequest): NormalizedSourceEvent; }`
  - `export function listFeedbackChannels(): FeedbackSourceChannel[]`
  - `export function syncSandboxChannels(sourceIds: string[]): Promise<NormalizedSourceEvent[]>`
  - `export function normalizeWebhookEvent(payload: WebhookIngestRequest): NormalizedSourceEvent`
  - `export function inboxItemsToStructuredRows(items: ReadonlyArray<Pick<InboxFeedbackItem, "text" | "authorId" | "segment" | "sourceLabel">>): StructuredFeedbackRow[]`
- Produces (in `src/lib/sources/sandboxFixtures.ts`):
  - `export interface WebhookSimulatorPreset { id: string; label: string; badge: string; payload: WebhookIngestRequest; }`
  - `export const WEBHOOK_SIMULATOR_PRESETS: readonly WebhookSimulatorPreset[]`

- [ ] **Step 1: Write the failing unit tests in `src/lib/sources/__tests__/adapters.test.ts`**

```ts
import { describe, expect, it } from "vitest";
import {
  inboxItemsToStructuredRows,
  listFeedbackChannels,
  normalizeWebhookEvent,
  syncSandboxChannels,
} from "@/lib/sources/adapters";
import { WEBHOOK_SIMULATOR_PRESETS } from "@/lib/sources/sandboxFixtures";

describe("FeedbackSourceAdapter layer", () => {
  it("lists Intercom, Slack, and Zendesk sandbox channels with accurate counts and no GitHub source", () => {
    const channels = listFeedbackChannels();
    expect(channels.map((c) => c.id)).toEqual([
      "intercom-support",
      "slack-feedback",
      "zendesk-enterprise",
    ]);
    for (const ch of channels) {
      expect(ch.mode).toBe("sandbox");
      expect(ch.itemCount).toBeGreaterThanOrEqual(4);
      expect(ch.provider).not.toBe("github");
    }
  });

  it("fetches normalized events for selected channel IDs and ignores unknown IDs", async () => {
    const events = await syncSandboxChannels(["intercom-support", "unknown-channel"]);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e.provider === "intercom" && e.externalId.length > 0)).toBe(true);
  });

  it("normalizes an incoming webhook payload into a deterministic sourceLabel and externalId", () => {
    const normalized = normalizeWebhookEvent({
      provider: "slack",
      channelName: "#enterprise-escalations",
      text: "SSO callback fails after rotating SAML cert.",
      authorId: "northwind-ops",
      segment: "enterprise",
    });
    expect(normalized.provider).toBe("slack");
    expect(normalized.sourceLabel).toBe("Slack · #enterprise-escalations");
    expect(normalized.externalId).toMatch(/^wh-/);
    expect(normalized.segment).toBe("enterprise");
  });

  it("converts inbox items to StructuredFeedbackRow[] preserving authorId, segment, and sourceLabel", () => {
    const rows = inboxItemsToStructuredRows([
      {
        text: "Webhook retries are missing.",
        authorId: "acct-1",
        segment: "enterprise",
        sourceLabel: "Zendesk #9012",
      },
    ]);
    expect(rows).toEqual([
      {
        text: "Webhook retries are missing.",
        authorId: "acct-1",
        segment: "enterprise",
        sourceLabel: "Zendesk #9012",
      },
    ]);
  });

  it("exposes at least 3 ready-to-fire webhook simulator presets", () => {
    expect(WEBHOOK_SIMULATOR_PRESETS.length).toBeGreaterThanOrEqual(3);
    for (const preset of WEBHOOK_SIMULATOR_PRESETS) {
      expect(preset.payload.text.trim().length).toBeGreaterThan(15);
    }
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/sources/__tests__/adapters.test.ts`
Expected: FAIL with module not found (`@/lib/sources/adapters`).

- [ ] **Step 3: Implement `src/lib/sources/sandboxFixtures.ts` and `src/lib/sources/adapters.ts`**

- In `src/lib/sources/sandboxFixtures.ts`:
  - Define 3 sandbox channels (`intercom-support`, `slack-feedback`, `zendesk-enterprise`) with 5–6 realistic, distinct SaaS feedback messages each (covering team invites, webhook retries/secret rotation, CSV export scale, RBAC/admin controls, dashboard latency) using realistic `authorId`s and `enterprise`/`default` segments. Zero fake API keys or real PII.
  - Export `WEBHOOK_SIMULATOR_PRESETS` (3 presets: Intercom enterprise escalation, Slack churn risk, Discord community bug report).
- In `src/lib/sources/adapters.ts`:
  - Implement `FeedbackSourceAdapter` for `"intercom"`, `"slack"`, `"zendesk"`, and `"discord"` (sandbox mode).
  - Generate fallback `externalId` in `normalizeWebhookPayload` as `` `wh-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` `` when `payload.externalId` is omitted (browser-safe, no `node:crypto` needed).
  - Format `sourceLabel` consistently (e.g., `Intercom · #support-inbox`, `Slack · #customer-feedback`, `Zendesk · Enterprise Queue`, `Discord · #bug-reports`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/sources/__tests__/adapters.test.ts`
Expected: PASS (5/5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/sources/sandboxFixtures.ts src/lib/sources/adapters.ts src/lib/sources/__tests__/adapters.test.ts
git commit -m "feat: add pluggable FeedbackSourceAdapter interface and sandbox fixtures"
```

---

### Task 3: Tenant-Isolated Workspace Inbox Persistence in Firestore

**Files:**
- Modify: `src/lib/db/firestore.ts` (add inbox CRUD functions + clean up `INBOX` in `deleteProject`)
- Test: `src/lib/db/__tests__/inboxPersistence.test.ts`

**Interfaces:**
- Consumes: `FIRESTORE_COLLECTIONS.INBOX`, `INBOX_LIMITS`, `InboxFeedbackItem`, `NormalizedSourceEvent`, `redactSecrets` from `@/lib/security/crypto`, `getWorkspaceWithAccessCheck` from `src/lib/db/firestore.ts`.
- Produces (exported from `src/lib/db/firestore.ts`):
  - `export function deriveInboxItemId(provider: FeedbackSourceProvider, externalId: string): string` (deterministic `sha256(`${provider}:${externalId}`).slice(0, 24)`)
  - `export function deriveWorkspaceWebhookToken(workspaceId: string): string` (HMAC-SHA256 of `workspaceId` using `SESSION_ENCRYPTION_KEY` or dev fallback, hex prefix 32 chars — deterministic, never stored in plaintext)
  - `export async function upsertInboxItems(workspaceId: string, viewer: WorkspaceViewer, events: readonly NormalizedSourceEvent[]): Promise<{ inserted: InboxFeedbackItem[]; skippedDuplicates: number; allItems: InboxFeedbackItem[] }>`
  - `export async function listInboxItems(workspaceId: string, viewer: WorkspaceViewer, options?: { unreadOnly?: boolean }): Promise<InboxFeedbackItem[]>`
  - `export async function markInboxItemsConsumed(workspaceId: string, viewer: WorkspaceViewer, itemIds: readonly string[], runId: string): Promise<number>`
  - `export async function clearInboxItems(workspaceId: string, viewer: WorkspaceViewer): Promise<number>`

- [ ] **Step 1: Write the failing persistence tests in `src/lib/db/__tests__/inboxPersistence.test.ts`**

```ts
import { beforeEach, describe, expect, it } from "vitest";
import {
  clearInboxItems,
  createWorkspace,
  listInboxItems,
  markInboxItemsConsumed,
  PayloadTooLargeError,
  resetMemoryDbForTests,
  upsertInboxItems,
  WorkspaceForbiddenError,
} from "@/lib/db/firestore";

describe("Workspace inbox persistence", () => {
  beforeEach(() => {
    resetMemoryDbForTests();
  });

  it("upserts items idempotently by provider:externalId and redacts secrets", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerAnonSessionId: "anon-1",
    });

    const first = await upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
      {
        provider: "intercom",
        externalId: "conv-100",
        channelName: "#support-inbox",
        text: "Our key sk-ant-api03-aaaaaaaaaaaaaaaaaaaaaaaa broke webhooks.",
        authorId: "northwind",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
    ]);
    expect(first.inserted).toHaveLength(1);
    expect(first.skippedDuplicates).toBe(0);
    expect(first.inserted[0].text).not.toContain("sk-ant-api03-");

    const replay = await upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
      {
        provider: "intercom",
        externalId: "conv-100",
        channelName: "#support-inbox",
        text: "Duplicate replay",
        authorId: "northwind",
        segment: "enterprise",
        sourceLabel: "Intercom · #support-inbox",
      },
    ]);
    expect(replay.inserted).toHaveLength(0);
    expect(replay.skippedDuplicates).toBe(1);
    expect(replay.allItems).toHaveLength(1);
  });

  it("blocks cross-tenant access and demo workspace mutations with WorkspaceForbiddenError", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerAnonSessionId: "anon-owner",
    });

    await expect(
      upsertInboxItems(ws.id, { anonSessionId: "anon-other" }, []),
    ).rejects.toThrow(WorkspaceForbiddenError);

    const demo = await createWorkspace({
      id: "demo-dub",
      repoSource: "public",
      repoFullName: "dubinc/dub",
      ownerType: "demo",
    });
    await expect(
      upsertInboxItems(demo.id, {}, []),
    ).rejects.toThrow(WorkspaceForbiddenError);
  });

  it("rejects individual items exceeding INBOX_LIMITS.MAX_ITEM_TEXT_BYTES with PayloadTooLargeError", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerAnonSessionId: "anon-1",
    });
    await expect(
      upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
        {
          provider: "slack",
          externalId: "msg-big",
          channelName: "#feedback",
          text: "x".repeat(9_000),
          authorId: null,
          segment: "default",
          sourceLabel: "Slack · #feedback",
        },
      ]),
    ).rejects.toThrow(PayloadTooLargeError);
  });

  it("marks items consumed and clears inbox cleanly", async () => {
    const ws = await createWorkspace({
      repoSource: "public",
      repoFullName: "acme/app",
      ownerType: "anon",
      ownerAnonSessionId: "anon-1",
    });
    const { inserted } = await upsertInboxItems(ws.id, { anonSessionId: "anon-1" }, [
      {
        provider: "zendesk",
        externalId: "zd-1",
        channelName: "Enterprise Queue",
        text: "Need SAML grace period.",
        authorId: "atlas",
        segment: "enterprise",
        sourceLabel: "Zendesk · Enterprise Queue",
      },
    ]);

    const updated = await markInboxItemsConsumed(
      ws.id,
      { anonSessionId: "anon-1" },
      [inserted[0].id],
      "run-42",
    );
    expect(updated).toBe(1);
    expect(await listInboxItems(ws.id, { anonSessionId: "anon-1" }, { unreadOnly: true })).toHaveLength(0);

    const cleared = await clearInboxItems(ws.id, { anonSessionId: "anon-1" });
    expect(cleared).toBe(1);
    expect(await listInboxItems(ws.id, { anonSessionId: "anon-1" })).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/lib/db/__tests__/inboxPersistence.test.ts`
Expected: FAIL with missing exports from `@/lib/db/firestore`.

- [ ] **Step 3: Implement inbox persistence helpers in `src/lib/db/firestore.ts`**

- Reuse existing `getWorkspaceWithAccessCheck`, `readDoc`, `writeDoc`, `listSubcollectionDocs`, and `deleteSubcollectionDocs` helpers.
- In `upsertInboxItems`, `markInboxItemsConsumed`, and `clearInboxItems`: check `if (workspace.ownerType === "demo") throw new WorkspaceForbiddenError("Demo workspace inbox is read-only.");`.
- In `upsertInboxItems`:
  - Validate `Buffer.byteLength(event.text, "utf8") <= INBOX_LIMITS.MAX_ITEM_TEXT_BYTES` (throw `PayloadTooLargeError` otherwise).
  - Run `redactSecrets(event.text)` before storing.
  - Check existing docs under `${FIRESTORE_COLLECTIONS.WORKSPACES}/${workspaceId}/${FIRESTORE_COLLECTIONS.INBOX}`; skip any `deriveInboxItemId(event.provider, event.externalId)` that already exists (`skippedDuplicates++`).
  - Enforce `INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE` (throw `PayloadTooLargeError` if `existing.length + newItems.length > INBOX_LIMITS.MAX_ITEMS_PER_WORKSPACE`).
- In `listInboxItems`: sort descending by `receivedAt` and filter `consumedByRunId === null` when `options?.unreadOnly` is true.
- In `deleteProject`: add `await deleteSubcollectionDocs(\`${basePath}/${FIRESTORE_COLLECTIONS.INBOX}\`);`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/lib/db/__tests__/inboxPersistence.test.ts`
Expected: PASS (4/4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/lib/db/firestore.ts src/lib/db/__tests__/inboxPersistence.test.ts
git commit -m "feat: add tenant-isolated workspace inbox persistence in Firestore"
```

---

### Task 4: API Routes for Channels, Sync, Inbox, and Webhook Receiver

**Files:**
- Create: `src/app/api/sources/channels/route.ts`
- Create: `src/app/api/sources/sync/route.ts`
- Create: `src/app/api/workspaces/[id]/inbox/route.ts`
- Create: `src/app/api/webhooks/feedback/[workspaceId]/route.ts`
- Test: `src/app/api/__tests__/sourcesAndWebhook.test.ts`

**Interfaces:**
- Consumes: `listFeedbackChannels`, `syncSandboxChannels`, `normalizeWebhookEvent`, `inboxItemsToStructuredRows` (Task 2); `upsertInboxItems`, `listInboxItems`, `markInboxItemsConsumed`, `clearInboxItems`, `deriveWorkspaceWebhookToken` (Task 3); `readGitHubSession`, `readAnonSession`, `verifyBearerTokenConstantTime` from `@/lib/security/crypto`.
- Produces (HTTP contracts):
  - `GET /api/sources/channels` -> `200 { channels: FeedbackSourceChannel[] }`
  - `POST /api/sources/sync` -> body `SourceSyncRequest`, returns `200 SourceSyncResponse` (`400`/`403`/`404`/`410`/`413`)
  - `GET /api/workspaces/[id]/inbox` -> `200 WorkspaceInboxResponse` (includes `webhookToken` only for non-demo owners; `null` for demo)
  - `PATCH /api/workspaces/[id]/inbox` -> body `{ itemIds: string[]; runId: string }`, returns `200 { updated: number }`
  - `DELETE /api/workspaces/[id]/inbox` -> `200 { cleared: number }`
  - `POST /api/webhooks/feedback/[workspaceId]` -> body `WebhookIngestRequest` (Zod-validated), auth via owner session cookie OR `X-SignalSpec-Webhook-Token` header verified with `verifyBearerTokenConstantTime`, returns `201 { item: InboxFeedbackItem; duplicate: boolean; unreadCount: number }` (`200` when `duplicate === true`).

- [ ] **Step 1: Write the failing API route tests in `src/app/api/__tests__/sourcesAndWebhook.test.ts`**

```ts
import { beforeEach, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { createWorkspace, deriveWorkspaceWebhookToken, resetMemoryDbForTests } from "@/lib/db/firestore";
import { createAnonSessionPayload, writeAnonSessionCookie } from "@/lib/security/crypto";
import { GET as channelsGet } from "@/app/api/sources/channels/route";
import { POST as syncPost } from "@/app/api/sources/sync/route";
import { DELETE as inboxDelete, GET as inboxGet, PATCH as inboxPatch } from "@/app/api/workspaces/[id]/inbox/route";
import { POST as webhookPost } from "@/app/api/webhooks/feedback/[workspaceId]/route";

function cookieHeaderForAnon(anonSessionId: string): string {
  const res = new Response();
  // Use NextResponse to mint the real encrypted anon cookie
  const nextRes = NextResponse.json({});
  writeAnonSessionCookie(nextRes, createAnonSessionPayload(anonSessionId));
  return nextRes.headers.get("set-cookie")?.split(";")[0] ?? "";
}
```
Include tests verifying:
1. `GET /api/sources/channels` returns 200 with the 3 sandbox channels.
2. `POST /api/sources/sync` with owner cookie returns 200 `{ syncedCount > 0, skippedDuplicates: 0, items, rows }`, and calling it a second time returns `{ syncedCount: 0, skippedDuplicates > 0 }`.
3. `POST /api/webhooks/feedback/[workspaceId]` works with `X-SignalSpec-Webhook-Token` (no cookie), redacts embedded secrets, returns 201 on first delivery and 200 `{ duplicate: true }` on replay, and returns 403 when neither owner cookie nor valid token is supplied.
4. `POST /api/webhooks/feedback/[workspaceId]` returns 413 when `text` exceeds 8 KB and 403 on `demo-dub`.
5. `GET` / `PATCH` / `DELETE /api/workspaces/[id]/inbox` return unread counts, mark items consumed, and clear the inbox for the owner while returning 403 for another user.

*(Import `NextResponse` from `"next/server"` in the test file.)*

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/app/api/__tests__/sourcesAndWebhook.test.ts`
Expected: FAIL with route modules not found.

- [ ] **Step 3: Implement the 4 route handlers**

- `src/app/api/sources/channels/route.ts`: `export const dynamic = "force-dynamic";` returning `NextResponse.json({ channels: listFeedbackChannels() })`.
- `src/app/api/sources/sync/route.ts`: validate body with Zod (`workspaceId: z.string().min(1)`, `sourceIds: z.array(z.string().min(1)).min(1)`), call `syncSandboxChannels(sourceIds)` then `upsertInboxItems(workspaceId, viewer, events)`, return `{ syncedCount: inserted.length, skippedDuplicates, items: allItems, rows: inboxItemsToStructuredRows(allItems.filter((i) => !i.consumedByRunId)) }`. Map typed Firestore errors (`WorkspaceNotFoundError` 404, `WorkspaceExpiredError` 410, `WorkspaceForbiddenError` 403, `PayloadTooLargeError` 413).
- `src/app/api/workspaces/[id]/inbox/route.ts`: handle `GET` (for `demo-dub`, return `{ items: [], unreadCount: 0, webhookToken: null }`; for owners return live items, unread count, and `deriveWorkspaceWebhookToken(id)`), `PATCH` (`markInboxItemsConsumed`), and `DELETE` (`clearInboxItems`).
- `src/app/api/webhooks/feedback/[workspaceId]/route.ts`: validate body with Zod (`provider: z.enum(["intercom", "slack", "zendesk", "discord"])`, `text: z.string().trim().min(1)`, optional `externalId`, `channelName`, `authorId`, `segment`). Authenticate via either owner session cookie OR `X-SignalSpec-Webhook-Token` header verified via `verifyBearerTokenConstantTime(headerToken, deriveWorkspaceWebhookToken(workspaceId))`. When authenticated via valid webhook token (non-demo workspace), resolve the workspace owner identity internally so `upsertInboxItems` still enforces non-demo and expiry checks without requiring a browser cookie.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx vitest run src/app/api/__tests__/sourcesAndWebhook.test.ts`
Expected: PASS (all route tests green).

- [ ] **Step 5: Commit**

```bash
git add src/app/api/sources/ src/app/api/workspaces/\[id\]/inbox/ src/app/api/webhooks/ src/app/api/__tests__/sourcesAndWebhook.test.ts
git commit -m "feat: add sources sync, workspace inbox, and webhook ingestion API routes"
```

---

### Task 5: Client Hook `useFeedbackInbox`

**Files:**
- Create: `src/hooks/useFeedbackInbox.ts`
- Modify: `src/hooks/index.ts` (export `useFeedbackInbox`)

**Interfaces:**
- Consumes: `GET /api/sources/channels`, `POST /api/sources/sync`, `GET/PATCH/DELETE /api/workspaces/[id]/inbox`, `POST /api/webhooks/feedback/[workspaceId]`.
- Produces (exported from `src/hooks/useFeedbackInbox.ts`):
  - `export interface UseFeedbackInboxResult { channels: FeedbackSourceChannel[]; items: InboxFeedbackItem[]; unreadItems: InboxFeedbackItem[]; unreadCount: number; webhookToken: string | null; isLoading: boolean; isSyncing: boolean; isSimulating: boolean; lastSyncNote: string | null; lastWebhookStatus: { status: number; duplicate: boolean; sourceLabel: string } | null; error: string | null; refreshInbox: () => Promise<void>; syncChannels: (sourceIds: string[]) => Promise<void>; simulateWebhook: (payload: WebhookIngestRequest) => Promise<void>; markConsumed: (itemIds: string[], runId: string) => Promise<void>; clearInbox: () => Promise<void>; }`

- [ ] **Step 1: Implement `src/hooks/useFeedbackInbox.ts` and export from `src/hooks/index.ts`**

- Fetch `GET /api/sources/channels` on mount (works in both demo and live workspaces).
- Fetch `GET /api/workspaces/${encodeURIComponent(workspaceId)}/inbox` on mount when `!readOnly`.
- `syncChannels(sourceIds)` calls `POST /api/sources/sync`, updates `items`, and sets `lastSyncNote` (e.g., `"Synced 6 new signals (2 already in inbox)"`).
- `simulateWebhook(payload)` sends a real `POST /api/webhooks/feedback/${encodeURIComponent(workspaceId)}` with JSON body, updates `lastWebhookStatus`, and refreshes inbox items.
- `markConsumed(itemIds, runId)` calls `PATCH /api/workspaces/${encodeURIComponent(workspaceId)}/inbox` and updates local state optimistically.
- `clearInbox()` calls `DELETE /api/workspaces/${encodeURIComponent(workspaceId)}/inbox` and resets `items` to `[]`.
- Zero `console.*`, zero `localStorage`.

- [ ] **Step 2: Run typecheck**

Run: `npx tsc --noEmit`
Expected: PASS (0 errors).

- [ ] **Step 3: Commit**

```bash
git add src/hooks/useFeedbackInbox.ts src/hooks/index.ts
git commit -m "feat: add useFeedbackInbox hook for sandbox sync and webhook simulation"
```

---

### Task 6: `FeedbackSourcesTab`, `FeedbackIngestionPanel`, and `WorkspaceShell` Integration

**Files:**
- Create: `src/components/workspace/FeedbackSourcesTab.tsx`
- Modify: `src/components/workspace/FeedbackIngestionPanel.tsx`
- Modify: `src/components/workspace/WorkspaceShell.tsx`
- Test: `src/components/workspace/__tests__/feedbackSources.test.tsx`

**Interfaces:**
- Consumes: `useFeedbackInbox`, `WEBHOOK_SIMULATOR_PRESETS`, `inboxItemsToStructuredRows`, `STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES`, UI primitives (`Badge`, `Button`, `MonoText`, `SegmentedControl`, `cn`).
- Produces:
  - `FeedbackSourcesTab` component rendering:
    1. **Connected Sources (`Sandbox`)**: checkbox/toggle cards for `intercom-support`, `slack-feedback`, `zendesk-enterprise` + `"Sync selected"` button + `lastSyncNote`.
    2. **Webhook Simulator**: displays `POST /api/webhooks/feedback/${workspaceId}` in `MonoText`, 3 preset trigger buttons from `WEBHOOK_SIMULATOR_PRESETS`, an optional collapsible custom message input (`provider`, `segment`, `text`), and inline `201 Created` / `200 Duplicate` status feedback.
    3. **Workspace Inbox**: unread item count (`tabular-nums`), `"Clear"` button, and preview of up to 5 unread items with `authorId`, `Enterprise` tag, and `sourceLabel`.
  - Updated `FeedbackIngestionPanel` with 3 tabs: `'sources'` (`Sources`, badge = `unreadCount > 0 ? unreadCount : undefined`), `'paste'` (`Paste`), `'csv'` (`Upload CSV`). Primary CTA submits `{ rows: inboxItemsToStructuredRows(unreadItems) }` when on `'sources'` tab, subject to the shared 150 KB byte gauge.
  - Updated `WorkspaceShell`: wires `useFeedbackInbox(workspaceId, isDemo)`, displays an unread count pill on the header `"Ingest feedback"` button when `!isDemo && inbox.unreadCount > 0`, and calls `inbox.markConsumed(ingestedItemIds, runDoc.id)` when `stage_2` completes.

- [ ] **Step 1: Write the failing component tests in `src/components/workspace/__tests__/feedbackSources.test.tsx`**

Test cases (mocking `global.fetch`):
1. Renders the `Sources` tab by default inside `FeedbackIngestionPanel` with the 3 sandbox channels badged `Sandbox`, and lets the user sync selected channels -> calls `POST /api/sources/sync` and displays unread inbox items.
2. Clicking a Webhook Simulator preset fires a real `POST /api/webhooks/feedback/<workspaceId>` fetch, displays the `201 Created` status pill, and adds the signal to the inbox preview.
3. Clicking `"Run extraction"` on the `Sources` tab submits `{ rows: StructuredFeedbackRow[] }` to `onSubmit` and disables submission when inbox payload exceeds 150 KB.
4. When `readOnly={true}` (Path A `demo-dub`), channels and webhook endpoint are visible for inspection, no mutation fetches occur, and Sync / Simulate / Run buttons are disabled.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx vitest run src/components/workspace/__tests__/feedbackSources.test.tsx`
Expected: FAIL (`FeedbackSourcesTab` not found).

- [ ] **Step 3: Implement `FeedbackSourcesTab.tsx`, update `FeedbackIngestionPanel.tsx` and `WorkspaceShell.tsx`**

- Follow Paper & Ink tokens (`bg-surface`, `bg-surface-sunken`, `border-line`, `text-fg`, `text-fg-muted`, `text-fg-subtle`, `text-meta`, `tabular-nums`, `MonoText`).
- Preserve existing `FeedbackIngestionPanel` props with optional `workspaceId` and `inbox` props (or default safe no-op state) so existing tests in `src/components/workspace/__tests__/workspaceInteractions.test.tsx` continue to pass without breaking.
- Keep `WorkspaceShell` chapter nav and header layout intact; only append the small `tabular-nums` unread pill inside the existing `"Ingest feedback"` button when `!isDemo && inbox.unreadCount > 0`.

- [ ] **Step 4: Run component and workspace interaction tests**

Run: `npx vitest run src/components/workspace/__tests__/feedbackSources.test.tsx src/components/workspace/__tests__/workspaceInteractions.test.tsx`
Expected: PASS (all tests green).

- [ ] **Step 5: Commit**

```bash
git add src/components/workspace/FeedbackSourcesTab.tsx src/components/workspace/FeedbackIngestionPanel.tsx src/components/workspace/WorkspaceShell.tsx src/components/workspace/__tests__/feedbackSources.test.tsx
git commit -m "feat: add Connected Sources sandbox tab and Webhook Simulator UI"
```

---

### Task 7: Full Verification Gate

**Files:**
- None (verification only)

- [ ] **Step 1: Run the full project verification gate**

Run: `npm run lint; if ($LASTEXITCODE -eq 0) { npx tsc --noEmit }; if ($LASTEXITCODE -eq 0) { npm test }; if ($LASTEXITCODE -eq 0) { npm run build }`
Expected:
- ESLint: 0 errors, 0 warnings
- `tsc --noEmit`: 0 errors
- Vitest: all existing + new test suites pass (including `complianceAudit.test.ts`)
- `next build`: standalone build succeeds cleanly
