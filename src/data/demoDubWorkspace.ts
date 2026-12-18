/**
 * SignalSpec — Path A Pre-Indexed `dubinc/dub` Instant Demo Dataset
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 * Every verbatim quote (`S-01`..`S-24`) is deterministically verified against
 * `scrubbedBuffer` via `verifySignalUnits`, every non-new `ImpactedFile.path`
 * exists in `repoGraph.canonicalManifest`, and every provisional/verified effort
 * score + cluster fingerprint is computed with the live SignalSpec engines.
 */

import {
  DEMO_WORKSPACE_ID,
  EXTRACTOR_VERSION,
  INDEXER_VERSION,
  SOLVER_VERSION,
} from "@/lib/constants";
import {
  compileInteractiveSpec,
  computeProvisionalEffort,
  computeVerifiedEffort,
  scrubFeedbackInput,
  sha256HexSync,
  verifySignalUnits,
  type UnverifiedSignalCandidate,
} from "@/lib/engine";
import type {
  BaseSpecDraft,
  CompiledSpecDoc,
  DecisionGatePatch,
  HydratedWorkspacePayload,
  OpportunityCluster,
  RepoGraph,
  SignalRunDoc,
  SignalUnit,
  SolutionOption,
  SolutionSetDoc,
  WorkspaceDoc,
} from "@/types/signalspec";

// ============================================================================
// 1. Canonical Snapshot Identifiers & Timestamps
// ============================================================================

const DEMO_CREATED_AT = "2025-05-12T14:30:00.000Z";
const DEMO_UPDATED_AT = "2025-05-12T14:35:00.000Z";

export const DEMO_DUB_COMMIT_SHA =
  "8c4e91f2b3a7d05e6c19f482a1d7b3e5094c2a18" as const;

export const DEMO_DUB_SNAPSHOT_KEY =
  `dubinc__dub__${DEMO_DUB_COMMIT_SHA}__${INDEXER_VERSION}` as const;

export const DEMO_DUB_SNAPSHOT_PATH =
  `publicRepoSnapshots/${DEMO_DUB_SNAPSHOT_KEY}` as const;

// ============================================================================
// 2. Stage 0 — Realistic `dubinc/dub` RepoGraph (70 Canonical Paths)
// ============================================================================

const CANONICAL_MANIFEST: string[] = [
  "README.md",
  "package.json",
  "turbo.json",
  "apps/web/package.json",
  "apps/web/middleware.ts",
  "apps/web/app/layout.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/page.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/links/page.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/settings/people/page.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/settings/domains/page.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/settings/webhooks/page.tsx",
  "apps/web/app/app.dub.co/(dashboard)/[slug]/settings/webhooks/[webhookId]/page.tsx",
  "apps/web/app/api/workspaces/route.ts",
  "apps/web/app/api/workspaces/[idOrSlug]/route.ts",
  "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
  "apps/web/app/api/workspaces/[idOrSlug]/invites/accept/route.ts",
  "apps/web/app/api/workspaces/[idOrSlug]/users/route.ts",
  "apps/web/app/api/links/route.ts",
  "apps/web/app/api/links/[linkId]/route.ts",
  "apps/web/app/api/links/bulk/route.ts",
  "apps/web/app/api/links/import/csv/route.ts",
  "apps/web/app/api/domains/route.ts",
  "apps/web/app/api/domains/[slug]/route.ts",
  "apps/web/app/api/domains/[slug]/verify/route.ts",
  "apps/web/app/api/webhooks/route.ts",
  "apps/web/app/api/webhooks/[webhookId]/route.ts",
  "apps/web/app/api/webhooks/[webhookId]/events/route.ts",
  "apps/web/app/api/webhooks/callback/route.ts",
  "apps/web/app/api/stripe/webhook/route.ts",
  "apps/web/lib/auth/workspace.ts",
  "apps/web/lib/auth/rbac.ts",
  "apps/web/lib/auth/session.ts",
  "apps/web/lib/auth/options.ts",
  "apps/web/lib/api/links/create-link.ts",
  "apps/web/lib/api/links/bulk-parse.ts",
  "apps/web/lib/api/links/bulk-create.ts",
  "apps/web/lib/api/links/utm-builder.ts",
  "apps/web/lib/api/domains/verify-domain.ts",
  "apps/web/lib/api/domains/cloudflare-dns.ts",
  "apps/web/lib/api/domains/ssl-status.ts",
  "apps/web/lib/api/workspaces/invites.ts",
  "apps/web/lib/api/workspaces/domain-verification.ts",
  "apps/web/lib/webhook/publish.ts",
  "apps/web/lib/webhook/qstash.ts",
  "apps/web/lib/webhook/signature.ts",
  "apps/web/lib/webhook/transform.ts",
  "apps/web/lib/stripe/index.ts",
  "apps/web/lib/tinybird/client.ts",
  "apps/web/lib/tinybird/record-click.ts",
  "apps/web/lib/upstash/redis.ts",
  "apps/web/lib/upstash/ratelimit.ts",
  "apps/web/lib/zod/schemas/links.ts",
  "apps/web/lib/zod/schemas/workspaces.ts",
  "apps/web/lib/zod/schemas/webhooks.ts",
  "apps/web/lib/zod/schemas/domains.ts",
  "apps/web/ui/workspaces/invite-teammates-modal.tsx",
  "apps/web/ui/workspaces/members-list.tsx",
  "apps/web/ui/workspaces/workspace-invite-banner.tsx",
  "apps/web/ui/links/bulk-link-import-modal.tsx",
  "apps/web/ui/links/utm-parameters-modal.tsx",
  "apps/web/ui/webhooks/webhook-events-logs.tsx",
  "apps/web/ui/webhooks/webhook-secret-card.tsx",
  "apps/web/ui/domains/domain-card-status.tsx",
  "apps/web/ui/domains/domain-dns-records.tsx",
  "packages/prisma/schema/schema.prisma",
  "packages/prisma/schema/workspace.prisma",
  "packages/prisma/schema/link.prisma",
  "packages/prisma/schema/domain.prisma",
  "packages/prisma/schema/webhook.prisma",
  "packages/utils/src/functions/url.ts",
];

const DEMO_REPO_GRAPH: RepoGraph = {
  repoFullName: "dubinc/dub",
  defaultBranch: "main",
  commitSha: DEMO_DUB_COMMIT_SHA,
  indexerVersion: INDEXER_VERSION,
  tokenCount: 28450,
  canonicalManifest: CANONICAL_MANIFEST,
  selectedTier1Paths: [
    "README.md",
    "package.json",
    "apps/web/package.json",
  ],
  selectedTier2Paths: [
    "packages/prisma/schema/schema.prisma",
    "packages/prisma/schema/workspace.prisma",
    "packages/prisma/schema/link.prisma",
    "packages/prisma/schema/webhook.prisma",
    "apps/web/middleware.ts",
    "apps/web/lib/auth/workspace.ts",
    "apps/web/lib/auth/rbac.ts",
    "apps/web/lib/stripe/index.ts",
    "apps/web/app/api/links/bulk/route.ts",
    "apps/web/app/api/webhooks/[webhookId]/route.ts",
  ],
  moduleMap: [
    {
      id: "workspace-invites-rbac",
      name: "Workspace Invites & RBAC",
      layer: "auth_billing",
      paths: [
        "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
        "apps/web/app/api/workspaces/[idOrSlug]/invites/accept/route.ts",
        "apps/web/lib/auth/workspace.ts",
        "apps/web/lib/auth/rbac.ts",
        "apps/web/lib/api/workspaces/invites.ts",
        "apps/web/lib/api/workspaces/domain-verification.ts",
        "apps/web/ui/workspaces/invite-teammates-modal.tsx",
        "apps/web/ui/workspaces/workspace-invite-banner.tsx",
      ],
      responsibility:
        "Enforces workspace membership, role checks (owner/member), 24h email invite tokens, and verified-domain join rules.",
      keyExportsOrRoutes: [
        "withWorkspace",
        "assertWorkspaceRole",
        "POST /api/workspaces/[idOrSlug]/invites",
        "POST /api/workspaces/[idOrSlug]/invites/accept",
      ],
    },
    {
      id: "links-bulk-import",
      name: "Bulk Link Creation & CSV Import",
      layer: "backend",
      paths: [
        "apps/web/app/api/links/bulk/route.ts",
        "apps/web/app/api/links/import/csv/route.ts",
        "apps/web/lib/api/links/bulk-parse.ts",
        "apps/web/lib/api/links/bulk-create.ts",
        "apps/web/lib/api/links/utm-builder.ts",
        "apps/web/lib/zod/schemas/links.ts",
        "apps/web/ui/links/bulk-link-import-modal.tsx",
        "packages/utils/src/functions/url.ts",
      ],
      responsibility:
        "Parses CSV uploads, constructs destination URLs with UTM query parameters, validates Zod link schemas, and performs batched Prisma inserts.",
      keyExportsOrRoutes: [
        "parseBulkLinkCsv",
        "bulkCreateLinks",
        "POST /api/links/bulk",
        "POST /api/links/import/csv",
      ],
    },
    {
      id: "webhooks-delivery",
      name: "Webhooks, QStash Delivery & Signing",
      layer: "backend",
      paths: [
        "apps/web/app/api/webhooks/route.ts",
        "apps/web/app/api/webhooks/[webhookId]/route.ts",
        "apps/web/app/api/webhooks/[webhookId]/events/route.ts",
        "apps/web/app/api/webhooks/callback/route.ts",
        "apps/web/lib/webhook/publish.ts",
        "apps/web/lib/webhook/qstash.ts",
        "apps/web/lib/webhook/signature.ts",
        "apps/web/ui/webhooks/webhook-events-logs.tsx",
        "apps/web/ui/webhooks/webhook-secret-card.tsx",
      ],
      responsibility:
        "Publishes link and conversion events through Upstash QStash, computes HMAC-SHA256 `Dub-Signature` headers, and surfaces delivery logs.",
      keyExportsOrRoutes: [
        "sendWebhooks",
        "signWebhookPayload",
        "POST /api/webhooks/callback",
        "GET /api/webhooks/[webhookId]/events",
      ],
    },
    {
      id: "custom-domains-ssl",
      name: "Custom Domains & Cloudflare SSL Verification",
      layer: "infra",
      paths: [
        "apps/web/app/api/domains/route.ts",
        "apps/web/app/api/domains/[slug]/verify/route.ts",
        "apps/web/lib/api/domains/verify-domain.ts",
        "apps/web/lib/api/domains/cloudflare-dns.ts",
        "apps/web/lib/api/domains/ssl-status.ts",
        "apps/web/ui/domains/domain-card-status.tsx",
        "apps/web/ui/domains/domain-dns-records.tsx",
      ],
      responsibility:
        "Checks apex A-record and CNAME verification against Vercel Domains API and diagnoses Cloudflare orange-cloud proxy conflicts.",
      keyExportsOrRoutes: [
        "verifyDomain",
        "inspectCloudflareProxyState",
        "POST /api/domains/[slug]/verify",
      ],
    },
    {
      id: "prisma-data-model",
      name: "Prisma Multi-File Schema",
      layer: "database",
      paths: [
        "packages/prisma/schema/schema.prisma",
        "packages/prisma/schema/workspace.prisma",
        "packages/prisma/schema/link.prisma",
        "packages/prisma/schema/domain.prisma",
        "packages/prisma/schema/webhook.prisma",
      ],
      responsibility:
        "Owns relational schemas for Workspaces, ProjectUsers, ProjectInvite, Link, Domain, and Webhook subscriptions in PlanetScale MySQL.",
    },
    {
      id: "edge-middleware-analytics",
      name: "Edge Redirect Middleware & Tinybird Analytics",
      layer: "auth_billing",
      paths: [
        "apps/web/middleware.ts",
        "apps/web/lib/tinybird/client.ts",
        "apps/web/lib/tinybird/record-click.ts",
        "apps/web/lib/upstash/redis.ts",
        "apps/web/lib/upstash/ratelimit.ts",
        "apps/web/lib/stripe/index.ts",
      ],
      responsibility:
        "Resolves short links at the edge via Upstash Redis, records click telemetry in Tinybird, and enforces Stripe plan quotas.",
    },
  ],
  dataModelSummary:
    "PlanetScale MySQL managed through Prisma multi-file schemas (`packages/prisma/schema/*.prisma`). Core models: `Project` (Workspace), `ProjectUsers` (role: owner | member), `ProjectInvite` (email-scoped 24h token), `Link` (domain, key, url, utm_* columns, projectId), `Domain` (verified, primary, target), and `Webhook` (secret, triggers, failureCount). Edge link resolution caches hot keys in Upstash Redis; click analytics stream asynchronously to Tinybird.",
  architecturalGuardrails: [
    "All workspace API routes MUST wrap handlers with `withWorkspace` (`apps/web/lib/auth/workspace.ts`) and never bypass role enforcement.",
    "Prisma models live in split files under `packages/prisma/schema/*.prisma`; schema changes require additive PlanetScale-safe migrations (no foreign-key constraints).",
    "Bulk link operations MUST stay within serverless request budgets or offload batches >100 rows cleanly while invalidating Upstash Redis link keys.",
    "Outbound webhook payloads MUST be signed via `signWebhookPayload` (`apps/web/lib/webhook/signature.ts`) using `Dub-Signature` (`t=<unix>,v1=<hmac>`).",
    "Destination URLs and UTM parameters are validated strictly by `apps/web/lib/zod/schemas/links.ts` before persistence.",
  ],
  productCapabilityMap: {
    productSummary:
      "Dub (`dubinc/dub`) is an open-source link management and attribution infrastructure built with Next.js App Router, Prisma (PlanetScale), Upstash Redis/QStash, Tinybird, and Stripe.",
    currentCapabilities: [
      {
        area: "Workspace Invitations & Membership",
        summary:
          "Supports per-email invitations via `ProjectInvite` with 24-hour expiration and binary owner/member roles.",
        relatedPaths: [
          "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
          "apps/web/lib/auth/rbac.ts",
          "packages/prisma/schema/workspace.prisma",
        ],
      },
      {
        area: "Bulk Link Import",
        summary:
          "Imports CSV files client-side via `bulk-link-import-modal.tsx` and posts rows to `/api/links/bulk`.",
        relatedPaths: [
          "apps/web/ui/links/bulk-link-import-modal.tsx",
          "apps/web/lib/api/links/bulk-parse.ts",
          "apps/web/app/api/links/bulk/route.ts",
        ],
      },
      {
        area: "Webhook Delivery",
        summary:
          "Dispatches link click, lead, and sale events via QStash with `Dub-Signature` HMAC headers and basic webhook event logs.",
        relatedPaths: [
          "apps/web/lib/webhook/publish.ts",
          "apps/web/lib/webhook/qstash.ts",
          "apps/web/ui/webhooks/webhook-events-logs.tsx",
        ],
      },
      {
        area: "Custom Domain Verification",
        summary:
          "Verifies custom short domains via DNS CNAME/A records backed by Vercel Domains API.",
        relatedPaths: [
          "apps/web/app/api/domains/[slug]/verify/route.ts",
          "apps/web/lib/api/domains/verify-domain.ts",
          "apps/web/ui/domains/domain-card-status.tsx",
        ],
      },
    ],
    explicitNonCapabilities: [
      "No reusable shareable workspace invite links or SAML/domain-gated auto-join approval queue.",
      "No granular RBAC permission presets beyond coarse owner/member roles during invitations.",
      "No automatic chunked background CSV import queue or multi-UTM parameter preservation past the 2,048-char destination slice.",
      "No self-serve dead-letter webhook event replay UI or configurable timestamp tolerance window in `Webhook`.",
      "No automated Cloudflare orange-cloud (proxied) DNS preflight detection distinguishing proxy-loop SSL errors from propagation delays.",
    ],
  },
};

// ============================================================================
// 3. Stage 1 — Multi-Channel Customer Feedback Document & 24 Verbatim Signals
// ============================================================================

const RAW_FEEDBACK_DOCUMENT = `[Source: Enterprise Churn Email | Author: derek.shaw@meridiancloud.io | Segment: enterprise]
Hi team,
Our security team paused the org-wide Dub rollout this week after an audit of workspace onboarding. Right now any workspace invite link or verified domain user lands straight into member permissions without an admin approval gate or role-scoped policy, and we cannot disable invite-link creation for non-owners. If we do not have admin-gated domain join and RBAC invite controls on the roadmap before renewal, we will have to migrate back to Bitly Enterprise.
Thanks, Derek

[Source: Intercom #4812 | Author: nina@growthloop.co | Segment: default]
Onboarding a 40-person marketing agency one email at a time is painful because invites expire after 24 hours. We just want a reusable 7-day workspace invite link that we can drop into our client Slack channel without having to re-send individual invitations every morning.

[Source: Enterprise Slack Connect | Author: priya.nair@vanguardfin.com | Segment: enterprise]
Following up on our Q2 renewal review: compliance requires that every user joining via our @vanguardfin.com domain stays in a pending approval queue until a Workspace Owner assigns a read-only or link-creator role. Self-serve instant workspace joining is a non-starter for our SOC2 auditors.

[Source: GitHub Issue #1942 | Author: marcus.bell@finledger.io | Segment: enterprise]
As an enterprise workspace admin, I need domain-matched team members to require explicit admin sign-off before accessing workspace links and billing settings. We are blocked from provisioning 120 analysts until RBAC role scoping exists on workspace invites.

[Source: Discord #feature-requests | Author: alex.rivera@launchstack.dev | Segment: default]
Would love a Slack-style shareable invite URL with a copy button inside the Invite Teammates modal so teammates on our startup plan can join with one click instead of waiting on email delivery.

[Source: Enterprise Slack Connect | Author: derek.shaw@meridiancloud.io | Segment: enterprise]
Update from our SecOps call today: we also caught that non-owner members can still invite external contractors via the API route when the UI hides the button, which is a hard blocker for our production workspace.

[Source: Enterprise Churn Email | Author: hannah.park@northstarbio.com | Segment: enterprise]
We ran into a critical onboarding failure where an invited contractor got stuck in a 403 loop after accepting an invite before SSO enforcement kicked in, and support confirmed there is no RBAC policy check on invite acceptance. Our VP of IT is threatening to cancel our annual contract over this.

[Source: GitHub Issue #2014 | Author: samir.patel@kinetichq.com | Segment: default]
When importing 350 campaign links via the Bulk Link Import CSV modal, any destination URL carrying utm_source, utm_medium, and utm_campaign silently drops everything after the second ampersand during CSV parsing. This broke our paid attribution across three product launches.

[Source: Enterprise Intercom #4905 | Author: claudia.weber@scalecommerce.de | Segment: enterprise]
Uploading a 1,200-row CSV of seasonal promo links consistently hits a 504 gateway timeout in the bulk import modal and leaves half the batch created without telling us which rows failed or succeeded. We cannot run our Black Friday link prep until bulk CSV imports stop timing out and truncating query strings.

[Source: Discord #help | Author: devon.brooks@indiecraft.co | Segment: default]
The bulk CSV importer keeps stripping my utm_content and utm_term query parameters whenever a destination URL already has a query string like ?ref=partner. I have to edit 80 links manually after every import.

[Source: GitHub Issue #2031 | Author: tomas.novak@adpulse.io | Segment: default]
In BulkLinkImportModal, the preview table shows full destination URLs with all five UTM tags intact, but the serialized payload sent to the backend truncates long URLs mid-parameter and drops utm_campaign silently.

[Source: Intercom #4938 | Author: rachel.kim@brightfunnel.com | Segment: default]
CSV imports over 400 rows freeze the browser tab for 20 seconds and then fail with a generic "Failed to import links" toast with zero row-level validation errors.

[Source: GitHub Issue #2044 | Author: omar.hassan@pixelgrid.app | Segment: default]
It would save hours if the bulk CSV importer automatically preserved custom query parameters alongside UTM columns and showed a downloadable error CSV for skipped rows.

[Source: Enterprise Churn Email | Author: lena.hofmann@payflow.eu | Segment: enterprise]
Our billing pipeline depends on Dub click and lead webhooks, and QStash delivery retries during our EU maintenance window failed after our receivers rejected Dub-Signature timestamps more than 5 minutes old. Because there is no self-serve dead-letter replay button, we lost 4,200 conversion events and are evaluating building an in-house redirector if this isn't fixed.

[Source: Enterprise Slack Connect | Author: jason.wu@orbitlabs.ai | Segment: enterprise]
We are completely blocked on webhook reliability: when our ingress endpoint returns a 502 for 90 seconds during deploys, Dub marks the webhook disabled after retries exhaust and gives us no way to replay failed events from the webhook logs screen.

[Source: Enterprise Intercom #5011 | Author: farah.almansoor@quantumbank.ae | Segment: enterprise]
Our security gateway flagged Dub-Signature header validation failures because clock skew between edge workers and our API triggered timestamp drift rejections, and support had to manually re-trigger events on the backend. We need configurable replay and clear signature diagnostics.

[Source: GitHub Issue #2078 | Author: kevin.olsen@dataweave.dev | Segment: default]
Once a webhook stops receiving 2xx responses and lands in a failed state, the Webhook Events Logs table shows the 500 response status code but has no Retry or Replay Event action, forcing us to reconcile missing lead events via manual database exports.

[Source: Discord #developers | Author: sofia.mendez@cartrocket.io | Segment: default]
Debugging Dub-Signature HMAC verification took us half a day because the webhook logs UI doesn't display the exact raw timestamp header or retry attempt number when deliveries fail.

[Source: Intercom #5049 | Author: ben.stokes@revops.co | Segment: default]
During traffic spikes our webhook consumer drops occasional bursts, and scrolling through webhook event logs without filtering by failed status or triggering a bulk replay makes incident recovery tedious.

[Source: Discord #domains | Author: lucas.graham@mintmedia.co | Segment: default]
I added my custom domain go.mintmedia.co on Cloudflare with the orange cloud proxy turned on, and Dub has been stuck on "Pending Verification" for 18 hours even though dig shows the CNAME pointing to cname.dub.co.

[Source: Intercom #5088 | Author: tessa.wright@studioflow.uk | Segment: default]
Our custom domain throws ERR_TOO_MANY_REDIRECTS and SSL handshake errors right after adding it because Cloudflare proxied mode intercepts the ACME challenge, and the domain card only says "Invalid Configuration" with no mention of turning off the orange cloud.

[Source: GitHub Issue #2095 | Author: andre.costa@velox.pt | Segment: default]
Please add an automated preflight check in the domain verification UI that detects Cloudflare proxy headers and tells users whether to switch to DNS-only (gray cloud) instead of making them guess why SSL provisioning stalled.

[Source: Enterprise Slack Connect | Author: megan.foster@harborhealth.com | Segment: enterprise]
Our IT team mandates keeping Cloudflare orange-cloud WAF enabled on all subdomains, so we are stuck trying to figure out whether Dub can support proxied Cloudflare SSL termination or if we must carve out a DNS-only CNAME for link tracking.

[Source: Discord #domains | Author: tariq.zayed@nomadpay.io | Segment: default]
Wish the Domains page didn't force me to disable Cloudflare proxy manually—can't Dub just handle SSL for proxied orange-cloud domains automatically behind the scenes?`;

const CANDIDATE_SIGNALS: UnverifiedSignalCandidate[] = [
  // CL-01 (S-01 .. S-07) — Workspace Invites & Enterprise RBAC
  {
    id: "S-01",
    verbatimQuote:
      "Right now any workspace invite link or verified domain user lands straight into member permissions without an admin approval gate or role-scoped policy, and we cannot disable invite-link creation for non-owners. If we do not have admin-gated domain join and RBAC invite controls on the roadmap before renewal, we will have to migrate back to Bitly Enterprise.",
    authorId: "derek.shaw@meridiancloud.io",
    segment: "enterprise",
    sourceLabel: "Enterprise Churn Email",
    type: "churn_risk",
    sentiment: "churn_risk",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "packages/prisma/schema/workspace.prisma",
      "apps/web/lib/auth/rbac.ts",
      "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
    ],
  },
  {
    id: "S-02",
    verbatimQuote:
      "Onboarding a 40-person marketing agency one email at a time is painful because invites expire after 24 hours. We just want a reusable 7-day workspace invite link that we can drop into our client Slack channel without having to re-send individual invitations every morning.",
    authorId: "nina@growthloop.co",
    segment: "default",
    sourceLabel: "Intercom #4812",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
      "apps/web/ui/workspaces/invite-teammates-modal.tsx",
    ],
  },
  {
    id: "S-03",
    verbatimQuote:
      "compliance requires that every user joining via our @vanguardfin.com domain stays in a pending approval queue until a Workspace Owner assigns a read-only or link-creator role. Self-serve instant workspace joining is a non-starter for our SOC2 auditors.",
    authorId: "priya.nair@vanguardfin.com",
    segment: "enterprise",
    sourceLabel: "Enterprise Slack Connect",
    type: "churn_risk",
    sentiment: "churn_risk",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "packages/prisma/schema/workspace.prisma",
      "apps/web/lib/auth/rbac.ts",
      "apps/web/lib/api/workspaces/domain-verification.ts",
    ],
  },
  {
    id: "S-04",
    verbatimQuote:
      "As an enterprise workspace admin, I need domain-matched team members to require explicit admin sign-off before accessing workspace links and billing settings. We are blocked from provisioning 120 analysts until RBAC role scoping exists on workspace invites.",
    authorId: "marcus.bell@finledger.io",
    segment: "enterprise",
    sourceLabel: "GitHub Issue #1942",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/lib/auth/rbac.ts",
      "apps/web/lib/auth/workspace.ts",
      "apps/web/ui/workspaces/invite-teammates-modal.tsx",
    ],
  },
  {
    id: "S-05",
    verbatimQuote:
      "Would love a Slack-style shareable invite URL with a copy button inside the Invite Teammates modal so teammates on our startup plan can join with one click instead of waiting on email delivery.",
    authorId: "alex.rivera@launchstack.dev",
    segment: "default",
    sourceLabel: "Discord #feature-requests",
    type: "feature_request",
    sentiment: "neutral",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/ui/workspaces/invite-teammates-modal.tsx",
      "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
    ],
  },
  {
    id: "S-06",
    verbatimQuote:
      "we also caught that non-owner members can still invite external contractors via the API route when the UI hides the button, which is a hard blocker for our production workspace.",
    authorId: "derek.shaw@meridiancloud.io",
    segment: "enterprise",
    sourceLabel: "Enterprise Slack Connect",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
      "apps/web/lib/auth/workspace.ts",
      "apps/web/lib/auth/rbac.ts",
    ],
  },
  {
    id: "S-07",
    verbatimQuote:
      "We ran into a critical onboarding failure where an invited contractor got stuck in a 403 loop after accepting an invite before SSO enforcement kicked in, and support confirmed there is no RBAC policy check on invite acceptance. Our VP of IT is threatening to cancel our annual contract over this.",
    authorId: "hannah.park@northstarbio.com",
    segment: "enterprise",
    sourceLabel: "Enterprise Churn Email",
    type: "churn_risk",
    sentiment: "churn_risk",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/app/api/workspaces/[idOrSlug]/invites/accept/route.ts",
      "apps/web/lib/auth/rbac.ts",
    ],
  },

  // CL-02 (S-08 .. S-13) — Bulk CSV UTM Import Truncation & Batch Timeout
  {
    id: "S-08",
    verbatimQuote:
      "When importing 350 campaign links via the Bulk Link Import CSV modal, any destination URL carrying utm_source, utm_medium, and utm_campaign silently drops everything after the second ampersand during CSV parsing. This broke our paid attribution across three product launches.",
    authorId: "samir.patel@kinetichq.com",
    segment: "default",
    sourceLabel: "GitHub Issue #2014",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/ui/links/bulk-link-import-modal.tsx",
      "apps/web/lib/api/links/bulk-parse.ts",
    ],
  },
  {
    id: "S-09",
    verbatimQuote:
      "Uploading a 1,200-row CSV of seasonal promo links consistently hits a 504 gateway timeout in the bulk import modal and leaves half the batch created without telling us which rows failed or succeeded. We cannot run our Black Friday link prep until bulk CSV imports stop timing out and truncating query strings.",
    authorId: "claudia.weber@scalecommerce.de",
    segment: "enterprise",
    sourceLabel: "Enterprise Intercom #4905",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/ui/links/bulk-link-import-modal.tsx",
      "apps/web/lib/api/links/bulk-parse.ts",
    ],
  },
  {
    id: "S-10",
    verbatimQuote:
      "The bulk CSV importer keeps stripping my utm_content and utm_term query parameters whenever a destination URL already has a query string like ?ref=partner. I have to edit 80 links manually after every import.",
    authorId: "devon.brooks@indiecraft.co",
    segment: "default",
    sourceLabel: "Discord #help",
    type: "blocker",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/lib/api/links/bulk-parse.ts",
      "apps/web/ui/links/bulk-link-import-modal.tsx",
    ],
  },
  {
    id: "S-11",
    verbatimQuote:
      "In BulkLinkImportModal, the preview table shows full destination URLs with all five UTM tags intact, but the serialized payload sent to the backend truncates long URLs mid-parameter and drops utm_campaign silently.",
    authorId: "tomas.novak@adpulse.io",
    segment: "default",
    sourceLabel: "GitHub Issue #2031",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/ui/links/bulk-link-import-modal.tsx",
      "apps/web/lib/api/links/bulk-parse.ts",
    ],
  },
  {
    id: "S-12",
    verbatimQuote:
      "CSV imports over 400 rows freeze the browser tab for 20 seconds and then fail with a generic \"Failed to import links\" toast with zero row-level validation errors.",
    authorId: "rachel.kim@brightfunnel.com",
    segment: "default",
    sourceLabel: "Intercom #4938",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/ui/links/bulk-link-import-modal.tsx",
      "apps/web/lib/api/links/bulk-parse.ts",
    ],
  },
  {
    id: "S-13",
    verbatimQuote:
      "It would save hours if the bulk CSV importer automatically preserved custom query parameters alongside UTM columns and showed a downloadable error CSV for skipped rows.",
    authorId: "omar.hassan@pixelgrid.app",
    segment: "default",
    sourceLabel: "GitHub Issue #2044",
    type: "workflow_friction",
    sentiment: "neutral",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/ui/links/bulk-link-import-modal.tsx",
      "apps/web/lib/api/links/bulk-parse.ts",
    ],
  },

  // CL-03 (S-14 .. S-19) — Webhook Timestamp Drift & Dead-Letter Event Replay
  {
    id: "S-14",
    verbatimQuote:
      "QStash delivery retries during our EU maintenance window failed after our receivers rejected Dub-Signature timestamps more than 5 minutes old. Because there is no self-serve dead-letter replay button, we lost 4,200 conversion events and are evaluating building an in-house redirector if this isn't fixed.",
    authorId: "lena.hofmann@payflow.eu",
    segment: "enterprise",
    sourceLabel: "Enterprise Churn Email",
    type: "churn_risk",
    sentiment: "churn_risk",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/lib/webhook/qstash.ts",
      "apps/web/lib/webhook/publish.ts",
      "apps/web/ui/webhooks/webhook-events-logs.tsx",
    ],
  },
  {
    id: "S-15",
    verbatimQuote:
      "We are completely blocked on webhook reliability: when our ingress endpoint returns a 502 for 90 seconds during deploys, Dub marks the webhook disabled after retries exhaust and gives us no way to replay failed events from the webhook logs screen.",
    authorId: "jason.wu@orbitlabs.ai",
    segment: "enterprise",
    sourceLabel: "Enterprise Slack Connect",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/app/api/webhooks/[webhookId]/route.ts",
      "apps/web/lib/webhook/publish.ts",
      "apps/web/ui/webhooks/webhook-events-logs.tsx",
    ],
  },
  {
    id: "S-16",
    verbatimQuote:
      "Our security gateway flagged Dub-Signature header validation failures because clock skew between edge workers and our API triggered timestamp drift rejections, and support had to manually re-trigger events on the backend. We need configurable replay and clear signature diagnostics.",
    authorId: "farah.almansoor@quantumbank.ae",
    segment: "enterprise",
    sourceLabel: "Enterprise Intercom #5011",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/lib/webhook/publish.ts",
      "apps/web/lib/webhook/qstash.ts",
      "apps/web/app/api/webhooks/[webhookId]/route.ts",
    ],
  },
  {
    id: "S-17",
    verbatimQuote:
      "Once a webhook stops receiving 2xx responses and lands in a failed state, the Webhook Events Logs table shows the 500 response status code but has no Retry or Replay Event action, forcing us to reconcile missing lead events via manual database exports.",
    authorId: "kevin.olsen@dataweave.dev",
    segment: "default",
    sourceLabel: "GitHub Issue #2078",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/ui/webhooks/webhook-events-logs.tsx",
      "apps/web/app/api/webhooks/[webhookId]/route.ts",
    ],
  },
  {
    id: "S-18",
    verbatimQuote:
      "Debugging Dub-Signature HMAC verification took us half a day because the webhook logs UI doesn't display the exact raw timestamp header or retry attempt number when deliveries fail.",
    authorId: "sofia.mendez@cartrocket.io",
    segment: "default",
    sourceLabel: "Discord #developers",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: [
      "apps/web/ui/webhooks/webhook-events-logs.tsx",
      "apps/web/lib/webhook/publish.ts",
    ],
  },
  {
    id: "S-19",
    verbatimQuote:
      "During traffic spikes our webhook consumer drops occasional bursts, and scrolling through webhook event logs without filtering by failed status or triggering a bulk replay makes incident recovery tedious.",
    authorId: "ben.stokes@revops.co",
    segment: "default",
    sourceLabel: "Intercom #5049",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/ui/webhooks/webhook-events-logs.tsx",
      "apps/web/app/api/webhooks/[webhookId]/route.ts",
    ],
  },

  // CL-04 (S-20 .. S-24) — Cloudflare Orange-Cloud Proxy Loop & SSL Diagnostics
  {
    id: "S-20",
    verbatimQuote:
      "I added my custom domain go.mintmedia.co on Cloudflare with the orange cloud proxy turned on, and Dub has been stuck on \"Pending Verification\" for 18 hours even though dig shows the CNAME pointing to cname.dub.co.",
    authorId: "lucas.graham@mintmedia.co",
    segment: "default",
    sourceLabel: "Discord #domains",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "user_misunderstanding",
    mappedModules: [
      "apps/web/lib/api/domains/verify-domain.ts",
      "apps/web/ui/domains/domain-card-status.tsx",
    ],
  },
  {
    id: "S-21",
    verbatimQuote:
      "Our custom domain throws ERR_TOO_MANY_REDIRECTS and SSL handshake errors right after adding it because Cloudflare proxied mode intercepts the ACME challenge, and the domain card only says \"Invalid Configuration\" with no mention of turning off the orange cloud.",
    authorId: "tessa.wright@studioflow.uk",
    segment: "default",
    sourceLabel: "Intercom #5088",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "user_misunderstanding",
    mappedModules: [
      "apps/web/lib/api/domains/verify-domain.ts",
      "apps/web/ui/domains/domain-card-status.tsx",
    ],
  },
  {
    id: "S-22",
    verbatimQuote:
      "Please add an automated preflight check in the domain verification UI that detects Cloudflare proxy headers and tells users whether to switch to DNS-only (gray cloud) instead of making them guess why SSL provisioning stalled.",
    authorId: "andre.costa@velox.pt",
    segment: "default",
    sourceLabel: "GitHub Issue #2095",
    type: "feature_request",
    sentiment: "neutral",
    capabilityRelation: "missing_capability",
    mappedModules: [
      "apps/web/lib/api/domains/verify-domain.ts",
      "apps/web/ui/domains/domain-card-status.tsx",
    ],
  },
  {
    id: "S-23",
    verbatimQuote:
      "Our IT team mandates keeping Cloudflare orange-cloud WAF enabled on all subdomains, so we are stuck trying to figure out whether Dub can support proxied Cloudflare SSL termination or if we must carve out a DNS-only CNAME for link tracking.",
    authorId: "megan.foster@harborhealth.com",
    segment: "enterprise",
    sourceLabel: "Enterprise Slack Connect",
    type: "workflow_friction",
    sentiment: "blocked",
    capabilityRelation: "user_misunderstanding",
    mappedModules: [
      "apps/web/lib/api/domains/verify-domain.ts",
      "apps/web/ui/domains/domain-card-status.tsx",
    ],
  },
  {
    id: "S-24",
    verbatimQuote:
      "Wish the Domains page didn't force me to disable Cloudflare proxy manually—can't Dub just handle SSL for proxied orange-cloud domains automatically behind the scenes?",
    authorId: "tariq.zayed@nomadpay.io",
    segment: "default",
    sourceLabel: "Discord #domains",
    type: "feature_request",
    sentiment: "neutral",
    capabilityRelation: "user_misunderstanding",
    mappedModules: [
      "apps/web/lib/api/domains/verify-domain.ts",
      "apps/web/ui/domains/domain-card-status.tsx",
    ],
  },
];

// Run Stage 1 deterministic scrubbing & verbatim span verification at module init
const SCRUBBED_DEMO_INPUT = scrubFeedbackInput({
  rawText: RAW_FEEDBACK_DOCUMENT,
});

const VERIFICATION_RESULT = verifySignalUnits(
  CANDIDATE_SIGNALS,
  SCRUBBED_DEMO_INPUT.scrubbedBuffer,
  SCRUBBED_DEMO_INPUT.offsetMap,
);

if (VERIFICATION_RESULT.failedSignalIds.length > 0) {
  throw new Error(
    `Demo dataset invariant violation: unverified quotes [${VERIFICATION_RESULT.failedSignalIds.join(", ")}]`,
  );
}

const VERIFIED_DEMO_SIGNALS: SignalUnit[] =
  VERIFICATION_RESULT.verifiedSignals.map((sig) => ({
    ...sig,
    duplicateOfId: null,
  }));

// ============================================================================
// 4. Stage 2 & 3 — Opportunity Clusters (Engineered for Lens Re-Ranking)
// ============================================================================

const CL01_MODULES = [
  "packages/prisma/schema/workspace.prisma",
  "apps/web/lib/auth/rbac.ts",
  "apps/web/lib/auth/workspace.ts",
  "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
  "apps/web/ui/workspaces/invite-teammates-modal.tsx",
];

const CL02_MODULES = [
  "apps/web/ui/links/bulk-link-import-modal.tsx",
  "apps/web/lib/api/links/bulk-parse.ts",
];

const CL03_MODULES = [
  "apps/web/app/api/webhooks/[webhookId]/route.ts",
  "apps/web/lib/webhook/publish.ts",
  "apps/web/lib/webhook/qstash.ts",
  "apps/web/ui/webhooks/webhook-events-logs.tsx",
];

const CL04_MODULES = [
  "apps/web/lib/api/domains/verify-domain.ts",
  "apps/web/ui/domains/domain-card-status.tsx",
];

const DEMO_CLUSTERS: OpportunityCluster[] = [
  {
    id: "CL-01",
    slug: "workspace-invite-rbac-policy",
    title: "Workspace Invite Links vs. Enterprise Admin-Gated RBAC",
    summary:
      "Enterprise security teams threaten churn over un-gated invite links, missing owner-only invite API checks, and lack of role-scoped domain join approvals, while self-serve agencies ask for reusable 7-day Slack-ready invite links.",
    signalIds: ["S-01", "S-02", "S-03", "S-04", "S-05", "S-06", "S-07"],
    mappedModules: CL01_MODULES,
    dominantCapabilityRelation: "missing_capability",
    contradiction: {
      summary:
        "Self-serve startups and agencies want frictionless reusable 7-day invite URLs, whereas SOC2 enterprise accounts demand admin-approved domain join queues and strict RBAC gating.",
      sideALabel: "Self-Serve Reusable 7-Day Invite Links",
      sideASignalIds: ["S-02", "S-05"],
      sideBLabel: "Enterprise Admin-Approved Domain Join & RBAC Gate",
      sideBSignalIds: ["S-01", "S-03", "S-04", "S-06", "S-07"],
    },
    provisionalEffort: computeProvisionalEffort(CL01_MODULES),
    verifiedEffort: null,
  },
  {
    id: "CL-02",
    slug: "bulk-csv-utm-import-truncation",
    title: "Bulk CSV Link Import UTM Parameter Truncation & Batch Timeout",
    summary:
      "Marketing teams importing 350–1,200 links via CSV hit silent UTM parameter truncation after existing query strings and 504 gateway timeouts without row-level error reporting.",
    signalIds: ["S-08", "S-09", "S-10", "S-11", "S-12", "S-13"],
    mappedModules: CL02_MODULES,
    dominantCapabilityRelation: "bug_in_existing_flow",
    contradiction: null,
    provisionalEffort: computeProvisionalEffort(CL02_MODULES),
    verifiedEffort: null,
  },
  {
    id: "CL-03",
    slug: "webhook-dlq-signature-replay",
    title: "Webhook Timestamp Drift & Self-Serve Dead-Letter Event Replay",
    summary:
      "Webhook consumers lose conversion events during maintenance windows and deploy spikes due to strict Dub-Signature timestamp checks, auto-disabled endpoints, and no self-serve replay action in the event logs UI.",
    signalIds: ["S-14", "S-15", "S-16", "S-17", "S-18", "S-19"],
    mappedModules: CL03_MODULES,
    dominantCapabilityRelation: "missing_capability",
    contradiction: null,
    provisionalEffort: computeProvisionalEffort(CL03_MODULES),
    verifiedEffort: null,
  },
  {
    id: "CL-04",
    slug: "custom-domain-cloudflare-ssl-diagnostics",
    title: "Cloudflare Orange-Cloud Proxy Loop & SSL Diagnostic Guidance",
    summary:
      "Users enabling Cloudflare orange-cloud proxy hit SSL handshake and redirect loops labeled generically as 'Invalid Configuration'; enterprise IT teams ask whether proxied WAF can work while others just need instant DNS-only preflight guidance.",
    signalIds: ["S-20", "S-21", "S-22", "S-23", "S-24"],
    mappedModules: CL04_MODULES,
    dominantCapabilityRelation: "user_misunderstanding",
    contradiction: {
      summary:
        "Some users expect Dub to terminate SSL behind Cloudflare's proxied orange-cloud WAF automatically, while others prefer a strict preflight check instructing teams to switch tracking subdomains to DNS-only (gray cloud).",
      sideALabel: "Support Proxied Cloudflare Orange-Cloud SSL",
      sideASignalIds: ["S-23", "S-24"],
      sideBLabel: "Strict DNS-Only CNAME Preflight Warning",
      sideBSignalIds: ["S-20", "S-21", "S-22"],
    },
    provisionalEffort: computeProvisionalEffort(CL04_MODULES),
    verifiedEffort: null,
  },
];

const DEMO_SIGNAL_RUN: SignalRunDoc = {
  id: "run_demo_dub_v1",
  scrubbedInputHash: SCRUBBED_DEMO_INPUT.scrubbedInputHash,
  extractorVersion: EXTRACTOR_VERSION,
  rawInputTruncated: SCRUBBED_DEMO_INPUT.rawInputTruncated,
  scrubbedBuffer: SCRUBBED_DEMO_INPUT.scrubbedBuffer,
  offsetMap: SCRUBBED_DEMO_INPUT.offsetMap,
  authorDedupVerified: true,
  signalUnits: VERIFIED_DEMO_SIGNALS,
  clusters: DEMO_CLUSTERS,
  createdAt: DEMO_CREATED_AT,
};

// ============================================================================
// 5. Stage 4 & 5 — Solution Sets (A/B/C), Decision Gates & Base Specs (CL-01..04)
// ============================================================================

function computeFingerprintSync(cluster: OpportunityCluster): string {
  const canonical = JSON.stringify({
    repoSnapshotPath: DEMO_DUB_SNAPSHOT_PATH,
    signalIds: Array.from(new Set(cluster.signalIds)).sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
    mappedModules: Array.from(new Set(cluster.mappedModules)).sort((a, b) =>
      a.localeCompare(b, "en"),
    ),
    solverVersion: SOLVER_VERSION,
  });
  return sha256HexSync(canonical);
}

function makeSolutionOption(
  input: Omit<SolutionOption, "verifiedEffort">,
): SolutionOption {
  return {
    ...input,
    verifiedEffort: computeVerifiedEffort({
      impactedFiles: input.impactedFiles,
      requiresMigration: input.requiresMigration,
      touchesAuthOrBilling: input.touchesAuthOrBilling,
    }),
  };
}

// --- CL-01 Solution Set ------------------------------------------------------

const CL01_OPTIONS: SolutionOption[] = [
  makeSolutionOption({
    tier: "A",
    archetype: "tactical_patch",
    title: "Enforce Owner-Only Invite Guard & Explicit Acceptance RBAC Check",
    tagline: "Low Blast Radius / Fast Ship",
    approachSummary:
      "Immediately closes the API bypass where non-owner members can create invites and fixes the 403 invite-acceptance loop in existing route handlers without altering the Prisma schema.",
    architectureNotes: [
      "Gate POST /api/workspaces/[idOrSlug]/invites strictly on `role === 'owner'` inside the route handler using `withWorkspace`.",
      "Normalize SSO/domain validation errors on `/invites/accept` so invited contractors see an actionable prompt instead of a 403 redirect loop.",
      "Hide invite creation controls for non-owners in `invite-teammates-modal.tsx` consistently with backend enforcement.",
    ],
    impactedFiles: [
      {
        path: "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Enforce owner-only role check via `withWorkspace` and reject member-initiated invite creation with 403.",
        symbols: ["POST", "DELETE"],
      },
      {
        path: "apps/web/app/api/workspaces/[idOrSlug]/invites/accept/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Resolve contractor SSO pre-check order before token consumption to eliminate the 403 acceptance loop.",
        symbols: ["POST"],
      },
      {
        path: "apps/web/ui/workspaces/invite-teammates-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Align client-side invite permissions with workspace owner role and display clear permission notice.",
        symbols: ["InviteTeammatesModal"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: true,
    resolvedSignalIds: ["S-06", "S-07"],
    deferredSignalIds: ["S-01", "S-02", "S-03", "S-04", "S-05"],
    contradictionResolution:
      "Defers both reusable invite links and enterprise domain approval queues while immediately plugging the RBAC security leak.",
    tradeoffs: {
      pros: [
        "Ships in one PR with zero PlanetScale schema migration.",
        "Eliminates the active security blocker [S-06] and 403 contractor loop [S-07].",
      ],
      cons: [
        "Does not satisfy SOC2 pending approval queue requirements [S-03, S-04].",
        "Does not add reusable 7-day invite links for agencies [S-02, S-05].",
      ],
      risks: [
        "Enterprise accounts may still churn if domain-join approvals remain unbuilt before renewal [S-01].",
      ],
    },
  }),
  makeSolutionOption({
    tier: "B",
    archetype: "architectural_fix",
    title: "Policy-Driven Workspace Invite Engine (Admin Approval Queue + Optional 7-Day Links)",
    tagline: "Complete Fix — Resolves Contradiction via Workspace Policy",
    approachSummary:
      "Introduces workspace-level `invitePolicy` (`admin_approval` vs `open_link`) and `defaultInviteRole` in `workspace.prisma`, enforcing RBAC across `withWorkspace`, API routes, domain auto-join, and the Invite Teammates modal.",
    architectureNotes: [
      "Extend `Project` and `ProjectInvite` in `workspace.prisma` with `invitePolicy`, `pendingApprovalStatus`, and optional `reusableToken` (7-day TTL when `invitePolicy === 'open_link'`).",
      "Enforce policy checks centrally inside `apps/web/lib/auth/rbac.ts` and `apps/web/lib/auth/workspace.ts` so neither API routes nor domain auto-join can escalate privileges.",
      "Update `apps/web/lib/api/workspaces/invites.ts` and `invite-teammates-modal.tsx` so enterprise workspaces see the pending approval queue while non-enterprise workspaces can toggle 7-day shareable links.",
    ],
    impactedFiles: [
      {
        path: "packages/prisma/schema/workspace.prisma",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add `invitePolicy`, `reusableInviteEnabled`, and `InviteApprovalStatus` fields to `Project` and `ProjectInvite`.",
        symbols: ["Project", "ProjectInvite"],
      },
      {
        path: "packages/prisma/migrations/20250512_workspace_invite_policy/migration.sql",
        isNewFile: true,
        changeType: "create",
        changeSummary:
          "Additive PlanetScale-safe SQL migration introducing workspace invite policy and approval queue columns.",
      },
      {
        path: "apps/web/lib/auth/rbac.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add `assertInvitePolicyPermission` and granular `readonly` / `link_creator` / `owner` capability checks.",
        symbols: ["assertInvitePolicyPermission", "WORKSPACE_ROLE_PERMISSIONS"],
      },
      {
        path: "apps/web/lib/auth/workspace.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Propagate `invitePolicy` and effective RBAC role into `withWorkspace` request context.",
        symbols: ["withWorkspace"],
      },
      {
        path: "apps/web/lib/api/workspaces/invites.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Support pending domain-join approval rows and policy-gated 7-day reusable invite tokens.",
        symbols: ["createWorkspaceInvite", "approvePendingInvite"],
      },
      {
        path: "apps/web/app/api/workspaces/[idOrSlug]/invites/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Enforce owner-only invite creation when `admin_approval` is active and expose approval queue endpoints.",
        symbols: ["GET", "POST", "PATCH"],
      },
      {
        path: "apps/web/app/api/workspaces/[idOrSlug]/invites/accept/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Transition domain-matched joiners into `pending_approval` when policy requires admin sign-off and resolve SSO 403 loops.",
        symbols: ["POST"],
      },
      {
        path: "apps/web/ui/workspaces/invite-teammates-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Render either the 7-day shareable invite URL controls or enterprise RBAC role selector + approval toggle based on workspace policy.",
        symbols: ["InviteTeammatesModal"],
      },
    ],
    requiresMigration: true,
    touchesAuthOrBilling: true,
    resolvedSignalIds: ["S-01", "S-02", "S-03", "S-04", "S-05", "S-06", "S-07"],
    deferredSignalIds: [],
    contradictionResolution:
      "Resolves Side A [S-02, S-05] and Side B [S-01, S-03, S-04] simultaneously via a workspace-scoped `invitePolicy` setting rather than forcing one model globally.",
    tradeoffs: {
      pros: [
        "Addresses all 7 signals including all 3 enterprise churn risks [S-01, S-03, S-07].",
        "Eliminates API-level RBAC bypasses [S-06] while unlocking self-serve agency onboarding [S-02].",
      ],
      cons: [
        "Requires an additive Prisma schema migration and updates to 7 existing files.",
      ],
      risks: [
        "Existing workspaces must default safely to `admin_approval` on Enterprise plans and `standard_email` on Pro/Free plans during backfill.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "C",
    archetype: "config_ux_guardrail",
    title: "Workspace Security Guardrail Banner & Owner-Only Invite Lock Toggle",
    tagline: "Config & UX Guardrail",
    approachSummary:
      "Adds an explicit Workspace Invite Security banner and read-only policy indicator inside Settings > People, surfacing current 24h email-only enforcement and SSO prerequisite warnings.",
    architectureNotes: [
      "Surface active RBAC role constraints in `workspace-invite-banner.tsx` and `invite-teammates-modal.tsx`.",
      "Expose a strict owner-only lock flag in `rbac.ts` for member invite actions without introducing reusable links or approval queues.",
    ],
    impactedFiles: [
      {
        path: "apps/web/lib/auth/rbac.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Centralize owner-only invite capability predicate.",
        symbols: ["canManageWorkspaceInvites"],
      },
      {
        path: "apps/web/ui/workspaces/workspace-invite-banner.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Display clear domain-join and SSO onboarding prerequisites to workspace admins.",
        symbols: ["WorkspaceInviteBanner"],
      },
      {
        path: "apps/web/ui/workspaces/invite-teammates-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Show owner-only enforcement state and 24h token expiration notice.",
        symbols: ["InviteTeammatesModal"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: true,
    resolvedSignalIds: ["S-06"],
    deferredSignalIds: ["S-01", "S-02", "S-03", "S-04", "S-05", "S-07"],
    contradictionResolution:
      "Clarifies existing security behavior without altering invitation data models.",
    tradeoffs: {
      pros: ["Minimal UI/auth diff with zero database risk."],
      cons: ["Does not unblock enterprise SOC2 onboarding [S-03] or reusable links [S-02]."],
      risks: ["High likelihood of enterprise churn if left as the sole fix [S-01]."],
    },
  }),
];

const CL01_GATES: DecisionGatePatch[] = [
  {
    id: "DG-01",
    question:
      "Should domain-matched SSO users join immediately or enter an admin approval queue?",
    contextNote:
      "Resolves the core contradiction between enterprise SOC2 controls [S-01, S-03] and frictionless team onboarding [S-02].",
    relatedSignalIds: ["S-01", "S-02", "S-03", "S-04"],
    defaultChoice: "B",
    options: {
      A: {
        label: "Allow Instant Domain Join (Default Member)",
        nonGoalsToAdd: [
          "Do not build a pending member approval queue or admin sign-off workflow for verified domain users.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a verified workspace domain, When an employee signs in with matching SSO domain, Then they are provisioned immediately as `member` unless explicitly blocked.",
        ],
        contractClause:
          "Keep domain-verified auto-join immediate without inserting a `pending_approval` gate.",
      },
      B: {
        label: "Require Enterprise Admin Approval Queue",
        nonGoalsToAdd: [
          "Do not auto-provision verified-domain users into active workspace roles on Enterprise plans without explicit Owner approval.",
        ],
        acceptanceCriteriaToAdd: [
          "Given an Enterprise workspace with `admin_approval` policy enabled, When a domain-matched user accepts or triggers domain join, Then their membership state is `pending_approval` and links/billing APIs return 403 until a Workspace Owner approves and assigns a role.",
        ],
        contractClause:
          "Enforce `pending_approval` state on Enterprise domain joins until explicitly approved by a Workspace Owner.",
      },
    },
  },
  {
    id: "DG-02",
    question:
      "Should reusable 7-day shareable invite links be enabled for non-enterprise workspaces?",
    contextNote:
      "Determines whether `ProjectInvite` supports multi-use 7-day tokens for agencies [S-02, S-05] while staying blocked on Enterprise.",
    relatedSignalIds: ["S-01", "S-02", "S-05", "S-06"],
    defaultChoice: "B",
    options: {
      A: {
        label: "Email-Only 24h Invites Everywhere (No Shareable Links)",
        nonGoalsToAdd: [
          "Do not generate multi-use or reusable workspace invite URLs for any plan tier.",
        ],
        acceptanceCriteriaToAdd: [
          "Given any workspace plan, When a Workspace Owner invites teammates, Then single-use email-bound 24h tokens are issued and no shareable link endpoint is exposed.",
        ],
        contractClause:
          "Restrict all workspace invitations to single-use, email-scoped 24-hour tokens.",
      },
      B: {
        label: "Enable 7-Day Reusable Links on Pro/Free; Locked Off on Enterprise",
        nonGoalsToAdd: [
          "Do not allow non-owner members or Enterprise workspaces to generate reusable invite URLs.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a Pro/Free workspace Owner, When they generate a reusable invite link in `InviteTeammatesModal`, Then a 7-day multi-use token is created and copyable, whereas Enterprise workspaces and non-owner members receive HTTP 403.",
        ],
        contractClause:
          "Allow Owner-created 7-day reusable invite links exclusively on non-Enterprise workspaces and enforce owner-only authorization at the API boundary.",
      },
    },
  },
];

const CL01_BASE_SPEC: BaseSpecDraft = {
  problemStatement:
    "Enterprise customers are threatening churn because workspace invitations lack owner-only API enforcement [S-06], trigger 403 loops for SSO contractors upon acceptance [S-07], and allow un-gated domain joins without role scoping [S-01, S-03, S-04]. Meanwhile, self-serve agencies struggle with 24-hour single-email invite expiration [S-02, S-05].",
  inScopeByTier: {
    A: [
      "Enforce strict owner-only authorization on `POST/DELETE /api/workspaces/[idOrSlug]/invites` [S-06].",
      "Fix SSO enforcement check ordering in `/invites/accept` to prevent 403 loops [S-07].",
      "Hide invite creation UI from non-owner members in `InviteTeammatesModal`.",
    ],
    B: [
      "Add workspace `invitePolicy` and `ProjectInvite` approval status in `workspace.prisma` [S-01, S-03].",
      "Enforce centralized RBAC checks in `rbac.ts` and `withWorkspace` across all invite routes [S-04, S-06].",
      "Resolve contractor 403 SSO loop on invite acceptance [S-07].",
      "Update `InviteTeammatesModal` to support policy-gated 7-day links and enterprise approval queues [S-02, S-05].",
    ],
    C: [
      "Add owner-only capability predicate in `rbac.ts` and display explicit security status in `WorkspaceInviteBanner`.",
    ],
  },
  baseNonGoals: [
    "Do not build full SCIM 2.0 directory sync or custom Okta attribute mapping in this task.",
    "Do not modify Stripe billing seat-proration formulas.",
  ],
  edgeCases: [
    {
      scenario: "Non-owner member calls POST /api/workspaces/[idOrSlug]/invites directly via cURL",
      expectedHandling:
        "Server rejects with HTTP 403 `Forbidden: Only workspace owners can issue invites under current policy`.",
      riskLevel: "high",
      relatedSignalIds: ["S-06"],
    },
    {
      scenario: "Invited external contractor accepts invite while workspace enforces SAML SSO",
      expectedHandling:
        "Show explicit SSO exemption or admin-approved contractor path before session rejection rather than looping 403.",
      riskLevel: "high",
      relatedSignalIds: ["S-07"],
    },
    {
      scenario: "Workspace upgrades from Pro (reusable link active) to Enterprise",
      expectedHandling:
        "Automatically revoke active reusable invite tokens and flip `invitePolicy` to `admin_approval`.",
      riskLevel: "medium",
      relatedSignalIds: ["S-01", "S-02"],
    },
  ],
  baseAcceptanceCriteria: [
    "Given a non-owner member session, When they send POST `/api/workspaces/[idOrSlug]/invites`, Then the endpoint returns HTTP 403 and no `ProjectInvite` record is created [S-06].",
    "Given a valid contractor invite token on an SSO-enabled workspace, When the contractor accepts the invite, Then they are routed cleanly without a 403 redirect loop [S-07].",
  ],
  baseExecutionContract: [
    "Wrap all workspace invite handlers with `withWorkspace` and never trust client-submitted role fields.",
    "Keep any PlanetScale migration strictly additive without foreign-key constraints.",
  ],
};

// --- CL-02 Solution Set ------------------------------------------------------

const CL02_OPTIONS: SolutionOption[] = [
  makeSolutionOption({
    tier: "A",
    archetype: "tactical_patch",
    title: "Fix URL Query-String CSV Escaping & Chunk Bulk API Calls into 100-Row Batches",
    tagline: "Low Blast Radius / Fast Ship",
    approachSummary:
      "Fixes ampersand/query-string splitting in `bulk-parse.ts` using native `URL` + `URLSearchParams` preservation and chunks client requests in `bulk-link-import-modal.tsx` into sequential 100-row batches to avoid 504 timeouts.",
    architectureNotes: [
      "Replace regex/comma-naive query splitting in `bulk-parse.ts` with RFC-4180 quoted-field parsing plus `new URL()` validation.",
      "Preserve all existing query parameters alongside `utm_*` columns without truncating at the second `&`.",
      "Dispatch batches of 100 rows from `bulk-link-import-modal.tsx` with per-batch progress and downloadable failed-row CSV summary.",
    ],
    impactedFiles: [
      {
        path: "apps/web/lib/api/links/bulk-parse.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Fix CSV field parsing and `URLSearchParams` merging so existing query strings and all 5 UTM tags remain intact.",
        symbols: ["parseBulkLinkCsv", "mergeDestinationUrlParams"],
      },
      {
        path: "apps/web/ui/links/bulk-link-import-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Chunk CSV submissions into 100-row batches with incremental progress bar and row-level error CSV export.",
        symbols: ["BulkLinkImportModal"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-08", "S-09", "S-10", "S-11", "S-12", "S-13"],
    deferredSignalIds: [],
    tradeoffs: {
      pros: [
        "Touches only 2 non-DB, non-auth files (`E = 1.5`) — fastest possible ship.",
        "Resolves both silent UTM truncation [S-08, S-10, S-11] and 504 batch timeouts [S-09, S-12].",
      ],
      cons: [
        "Very large imports (>5,000 rows) still rely on the browser tab staying open during sequential batching.",
      ],
      risks: [
        "Partial failure between batch 3 and 4 requires idempotent key conflict handling on retry.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "B",
    archetype: "architectural_fix",
    title: "Streaming Server-Side CSV Import Pipeline with QStash Batching & Zod Validation",
    tagline: "Complete Fix — Background Server Processing",
    approachSummary:
      "Moves CSV parsing and UTM assembly into a streaming server endpoint (`/api/links/import/csv`) backed by a dedicated QStash batch worker and unified Zod URL schema validation.",
    architectureNotes: [
      "Parse and validate CSV streams server-side in `apps/web/app/api/links/import/csv/route.ts` using `apps/web/lib/zod/schemas/links.ts`.",
      "Use `apps/web/lib/api/links/utm-builder.ts` and `bulk-create.ts` inside a new QStash job helper (`bulk-job-queue.ts`) for >100-row uploads.",
      "Update `bulk-link-import-modal.tsx` to poll job status and surface per-row errors.",
    ],
    impactedFiles: [
      {
        path: "apps/web/app/api/links/import/csv/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Accept multipart CSV uploads, validate rows, and enqueue >100-row imports asynchronously.",
        symbols: ["POST"],
      },
      {
        path: "apps/web/lib/api/links/bulk-job-queue.ts",
        isNewFile: true,
        changeType: "create",
        changeSummary:
          "QStash-backed bulk link batch worker with per-row failure tracking.",
      },
      {
        path: "apps/web/lib/api/links/bulk-parse.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Fix RFC-4180 CSV quote and ampersand parsing without truncation.",
        symbols: ["parseBulkLinkCsv"],
      },
      {
        path: "apps/web/lib/api/links/bulk-create.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Return structured per-row validation and duplicate-key results.",
        symbols: ["bulkCreateLinks"],
      },
      {
        path: "apps/web/lib/api/links/utm-builder.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Safely append UTM tags onto URLs with pre-existing `?ref=` query strings.",
        symbols: ["constructUrlWithUtms"],
      },
      {
        path: "apps/web/lib/zod/schemas/links.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Raise destination URL length guard cleanly and validate UTM fields post-merge.",
        symbols: ["createLinkBodySchema"],
      },
      {
        path: "apps/web/ui/links/bulk-link-import-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Display async import progress and downloadable rejected-row CSV.",
        symbols: ["BulkLinkImportModal"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-08", "S-09", "S-10", "S-11", "S-12", "S-13"],
    deferredSignalIds: [],
    tradeoffs: {
      pros: [
        "Eliminates browser tab freezes completely [S-12] and handles 10,000+ row CSVs reliably.",
      ],
      cons: [
        "Higher implementation surface (7 files including a new QStash worker module).",
      ],
      risks: [
        "Requires QStash local dev fallback handling when testing CSV imports offline.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "C",
    archetype: "config_ux_guardrail",
    title: "Strict CSV Preview Parity Warning & Hard 250-Row Upload Guardrail",
    tagline: "Config & UX Guardrail",
    approachSummary:
      "Adds pre-submission URL truncation detection in `bulk-link-import-modal.tsx`, enforces a clear 250-row CSV ceiling with split guidance, and surfaces exact Zod validation errors per row.",
    architectureNotes: [
      "Compare preview URL vs serialized payload URL in `bulk-link-import-modal.tsx` and warn before submit if any query param would be dropped.",
      "Normalize `packages/utils/src/functions/url.ts` URL query builder helpers.",
    ],
    impactedFiles: [
      {
        path: "apps/web/ui/links/bulk-link-import-modal.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Enforce 250-row client upload cap with clear validation error table.",
        symbols: ["BulkLinkImportModal"],
      },
      {
        path: "apps/web/lib/zod/schemas/links.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Expose row-indexed Zod error messages for CSV validation.",
        symbols: ["bulkCreateLinksBodySchema"],
      },
      {
        path: "packages/utils/src/functions/url.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Verify URL query parameter preservation helper.",
        symbols: ["getUrlWithUtmParams"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-11", "S-12"],
    deferredSignalIds: ["S-08", "S-09", "S-10", "S-13"],
    tradeoffs: {
      pros: ["Stops silent attribution corruption by blocking mismatched payloads."],
      cons: ["Forces enterprise teams with 1,200-row campaigns to split CSVs manually [S-09]."],
      risks: ["Poor UX for large Black Friday campaign launches."],
    },
  }),
];

const CL02_GATES: DecisionGatePatch[] = [
  {
    id: "DG-01",
    question:
      "How should CSV import handle rows whose `key` already exists on the target domain?",
    contextNote:
      "Needed when retrying partially completed 1,200-row uploads [S-09] without overwriting live campaign links.",
    relatedSignalIds: ["S-09", "S-12", "S-13"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Skip Existing Keys & Export Error CSV (Safe Default)",
        nonGoalsToAdd: [
          "Do not overwrite existing short links during bulk CSV import.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a CSV containing duplicate short keys, When imported, Then existing links remain untouched and duplicate rows are included in the downloadable error CSV with reason `key_already_exists`.",
        ],
        contractClause:
          "Treat existing `(domain, key)` collisions as non-destructive row errors returned in the error CSV.",
      },
      B: {
        label: "Opt-In Upsert Destination URL & UTMs",
        nonGoalsToAdd: [
          "Do not overwrite existing links unless the user explicitly checks `Update existing links` before import.",
        ],
        acceptanceCriteriaToAdd: [
          "Given `Update existing links` is checked, When an imported row matches an existing `(domain, key)`, Then its destination URL and UTM parameters are updated and Redis cache is invalidated.",
        ],
        contractClause:
          "Allow explicit opt-in upsert on `(domain, key)` collisions with mandatory Redis cache invalidation.",
      },
    },
  },
  {
    id: "DG-02",
    question:
      "When a CSV destination URL already contains UTM parameters AND separate CSV UTM columns exist, which takes precedence?",
    contextNote:
      "Prevents silent parameter loss reported across [S-08, S-10, S-11].",
    relatedSignalIds: ["S-08", "S-10", "S-11"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Preserve Non-UTM Query Params; CSV Columns Override Matching UTM Keys",
        nonGoalsToAdd: [
          "Do not strip non-UTM query parameters such as `?ref=partner` when appending CSV UTM columns.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a destination URL `https://example.com/?ref=partner&utm_source=old` and CSV column `utm_source=meta`, When parsed, Then the resulting URL preserves `ref=partner` and sets `utm_source=meta` alongside all other UTM tags.",
        ],
        contractClause:
          "Merge URLs via `URLSearchParams` preserving all non-UTM query parameters while letting non-empty CSV UTM columns override matching `utm_*` keys.",
      },
      B: {
        label: "Keep Inline Destination Query String Immutable; Ignore Conflicting CSV Columns",
        nonGoalsToAdd: [
          "Do not mutate any query parameter already present on the destination URL string.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a destination URL that already contains `utm_source=old`, When imported with CSV column `utm_source=meta`, Then the inline URL query string is preserved verbatim and only missing UTM tags are appended.",
        ],
        contractClause:
          "Preserve all existing query parameters on the destination URL verbatim and append only absent `utm_*` keys.",
      },
    },
  },
];

const CL02_BASE_SPEC: BaseSpecDraft = {
  problemStatement:
    "Bulk CSV imports truncate destination URLs carrying multiple `&` query parameters and UTM tags [S-08, S-10, S-11] and hit 504 gateway timeouts or browser freezes above 400–1,200 rows without row-level error reporting [S-09, S-12, S-13].",
  inScopeByTier: {
    A: [
      "Fix CSV query-string and UTM merging in `bulk-parse.ts` using `URL` + `URLSearchParams` [S-08, S-10, S-11].",
      "Batch CSV submissions into 100-row chunks inside `BulkLinkImportModal` to eliminate 504s and tab freezes [S-09, S-12].",
      "Provide a downloadable CSV of failed rows with explicit validation reasons [S-13].",
    ],
    B: [
      "Stream and validate CSV uploads server-side in `/api/links/import/csv` [S-09, S-12].",
      "Enqueue >100-row batches via QStash `bulk-job-queue.ts` with row-level status tracking [S-09, S-13].",
      "Fix UTM + custom query parameter preservation across `bulk-parse.ts` and `utm-builder.ts` [S-08, S-10, S-11].",
    ],
    C: [
      "Detect preview-vs-payload URL mismatch and enforce a 250-row upload guardrail in `BulkLinkImportModal`.",
    ],
  },
  baseNonGoals: [
    "Do not redesign single-link creation modal (`utm-parameters-modal.tsx`) or link analytics schemas.",
    "Do not alter Tinybird click attribution ingestion.",
  ],
  edgeCases: [
    {
      scenario: "Destination URL contains `?ref=partner&a=1&b=2` inside unquoted or quoted CSV cell",
      expectedHandling:
        "Preserve every non-UTM query parameter in order and append all 5 UTM fields cleanly.",
      riskLevel: "high",
      relatedSignalIds: ["S-08", "S-10"],
    },
    {
      scenario: "1,200-row CSV upload hits temporary network error mid-batch",
      expectedHandling:
        "Report exact succeeded count and allow downloading only the un-created/failed rows as a retryable CSV.",
      riskLevel: "medium",
      relatedSignalIds: ["S-09", "S-12", "S-13"],
    },
  ],
  baseAcceptanceCriteria: [
    "Given a CSV row with destination `https://acme.io/promo?ref=partner&tier=pro` and all 5 UTM columns populated, When parsed and submitted, Then the persisted `Link.url` contains `?ref=partner&tier=pro` and all 5 UTM parameters intact [S-08, S-10, S-11].",
    "Given a 1,200-row valid CSV upload, When submitted from `BulkLinkImportModal`, Then all 1,200 links complete without a 504 timeout and failed rows can be downloaded as CSV [S-09, S-12, S-13].",
  ],
  baseExecutionContract: [
    "Invalidate Upstash Redis keys for every newly created or updated `(domain, key)`.",
    "Validate every destination URL with `apps/web/lib/zod/schemas/links.ts` before database insertion.",
  ],
};

// --- CL-03 Solution Set ------------------------------------------------------

const CL03_OPTIONS: SolutionOption[] = [
  makeSolutionOption({
    tier: "A",
    archetype: "tactical_patch",
    title: "Fresh-Timestamp Retry Signing & Single-Event Replay Action",
    tagline: "Low Blast Radius / Fast Ship",
    approachSummary:
      "Ensures QStash retries compute a fresh `Dub-Signature` timestamp on each delivery attempt rather than reusing the initial enqueue timestamp, and adds a single-event Replay button to Webhook Events Logs.",
    architectureNotes: [
      "Recompute `t=<now>` inside `apps/web/lib/webhook/signature.ts` / `publish.ts` per QStash retry attempt so 5-minute replay windows never reject delayed retries.",
      "Add a `POST /api/webhooks/[webhookId]/events` replay handler for individual failed event IDs.",
      "Expose a Replay action button and raw `Dub-Signature` timestamp/attempt metadata in `webhook-events-logs.tsx`.",
    ],
    impactedFiles: [
      {
        path: "apps/web/lib/webhook/signature.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Generate fresh Unix timestamp on each webhook retry attempt before HMAC-SHA256 signing.",
        symbols: ["signWebhookPayload"],
      },
      {
        path: "apps/web/app/api/webhooks/[webhookId]/events/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add POST replay endpoint re-enqueuing a logged webhook event through QStash.",
        symbols: ["GET", "POST"],
      },
      {
        path: "apps/web/ui/webhooks/webhook-events-logs.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add per-row Replay button, failed-status filter, and timestamp/attempt diagnostics.",
        symbols: ["WebhookEventsLogs"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-14", "S-16", "S-17", "S-18"],
    deferredSignalIds: ["S-15", "S-19"],
    tradeoffs: {
      pros: [
        "Eliminates clock/retry timestamp drift rejections [S-14, S-16] without schema changes.",
        "Unblocks manual per-event replay from the logs UI [S-17].",
      ],
      cons: [
        "Does not add bulk dead-letter replay [S-19] or auto-recovery for disabled webhooks [S-15].",
      ],
      risks: [
        "Replaying events relies on existing Tinybird/Redis event retention window.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "B",
    archetype: "architectural_fix",
    title: "Durable Dead-Letter Queue, Auto-Reenable Probe & Bulk Event Replay",
    tagline: "Complete Fix — Full Reliability & DLQ Replay",
    approachSummary:
      "Persists failed webhook deliveries in a dead-letter state inside `webhook.prisma`, updates QStash callback handling to preserve fresh retry signatures, supports bulk/filtered replay, and allows one-click webhook reactivation.",
    architectureNotes: [
      "Extend `Webhook` in `packages/prisma/schema/webhook.prisma` with `disabledAt`, `lastFailureReason`, and DLQ metadata.",
      "Re-sign payloads with fresh attempt timestamps in `publish.ts` and `qstash.ts`, and record structured attempt diagnostics in `callback/route.ts`.",
      "Add filtered bulk replay and endpoint reactivation inside `apps/web/app/api/webhooks/[webhookId]/route.ts` and `events/route.ts` + `webhook-events-logs.tsx`.",
    ],
    impactedFiles: [
      {
        path: "packages/prisma/schema/webhook.prisma",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add `disabledAt`, `lastErrorStatus`, and `replayableUntil` tracking columns.",
        symbols: ["Webhook"],
      },
      {
        path: "packages/prisma/migrations/20250512_webhook_dlq_replay/migration.sql",
        isNewFile: true,
        changeType: "create",
        changeSummary:
          "Additive PlanetScale migration for webhook failure diagnostics and replay state.",
      },
      {
        path: "apps/web/lib/webhook/publish.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Ensure fresh per-attempt signing and structured DLQ persistence on terminal failure.",
        symbols: ["sendWebhooks"],
      },
      {
        path: "apps/web/lib/webhook/qstash.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Pass retry attempt header and failure callback metadata cleanly.",
        symbols: ["publishWebhookToQStash"],
      },
      {
        path: "apps/web/app/api/webhooks/callback/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Record HTTP status, timestamp, and attempt number into event logs without dropping DLQ entries.",
        symbols: ["POST"],
      },
      {
        path: "apps/web/app/api/webhooks/[webhookId]/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Support re-enabling disabled webhooks and optional bulk replay trigger.",
        symbols: ["PATCH"],
      },
      {
        path: "apps/web/app/api/webhooks/[webhookId]/events/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add status filtering and single/bulk dead-letter replay endpoint.",
        symbols: ["GET", "POST"],
      },
      {
        path: "apps/web/ui/webhooks/webhook-events-logs.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Render failed-status filters, bulk replay button, and full `Dub-Signature` timestamp + attempt telemetry.",
        symbols: ["WebhookEventsLogs"],
      },
    ],
    requiresMigration: true,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-14", "S-15", "S-16", "S-17", "S-18", "S-19"],
    deferredSignalIds: [],
    tradeoffs: {
      pros: [
        "Resolves all 6 signals including enterprise churn risk [S-14] and disabled-webhook recovery [S-15].",
      ],
      cons: [
        "Touches 7 existing files plus a Prisma migration.",
      ],
      risks: [
        "Bulk replay bursts must respect QStash rate limits and target receiver concurrency.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "C",
    archetype: "config_ux_guardrail",
    title: "Webhook Signature Debugger & Failure Diagnostics Drawer",
    tagline: "Config & UX Guardrail",
    approachSummary:
      "Surfaces the exact `Dub-Signature` timestamp, expected HMAC verification snippet, and status filters in the webhook UI without implementing backend DLQ replay.",
    architectureNotes: [
      "Display raw timestamp, attempt count, and signature verification examples in `webhook-events-logs.tsx` and `webhook-secret-card.tsx`.",
    ],
    impactedFiles: [
      {
        path: "apps/web/ui/webhooks/webhook-events-logs.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Show raw signature timestamp, attempt count, and failed-status filter.",
        symbols: ["WebhookEventsLogs"],
      },
      {
        path: "apps/web/ui/webhooks/webhook-secret-card.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Document recommended 5-minute clock-skew verification window and HMAC snippet.",
        symbols: ["WebhookSecretCard"],
      },
      {
        path: "apps/web/lib/webhook/signature.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Export timestamp header metadata helper for log inspection.",
        symbols: ["signWebhookPayload"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-18"],
    deferredSignalIds: ["S-14", "S-15", "S-16", "S-17", "S-19"],
    tradeoffs: {
      pros: ["Fastest diagnostic improvement for developers debugging HMAC [S-18]."],
      cons: ["Does not stop lost conversion events [S-14, S-15, S-17]."],
      risks: ["Enterprise churn remains unmitigated."],
    },
  }),
];

const CL03_GATES: DecisionGatePatch[] = [
  {
    id: "DG-01",
    question:
      "Should QStash retries regenerate a fresh `Dub-Signature` timestamp per attempt or keep the original event timestamp?",
    contextNote:
      "Receivers enforcing a standard 5-minute Stripe-style tolerance reject stale retry timestamps [S-14, S-16].",
    relatedSignalIds: ["S-14", "S-16"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Regenerate Fresh Timestamp Per Delivery Attempt (Recommended)",
        nonGoalsToAdd: [
          "Do not embed stale enqueue timestamps inside `Dub-Signature` headers during QStash retries.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a webhook event retried 10 minutes after initial creation, When QStash dispatches the retry, Then `Dub-Signature` carries `t=<currentAttemptUnixSeconds>` and a matching HMAC signature.",
        ],
        contractClause:
          "Compute `Dub-Signature` timestamp and HMAC fresh at dispatch time for every retry or manual replay.",
      },
      B: {
        label: "Keep Original Timestamp & Document 24h Receiver Tolerance",
        nonGoalsToAdd: [
          "Do not modify `signWebhookPayload` timestamp generation during QStash retries.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a webhook retry or replay, When dispatched, Then the original event creation timestamp is preserved and documented in `WebhookSecretCard`.",
        ],
        contractClause:
          "Preserve original event timestamp in `Dub-Signature` across retries.",
      },
    },
  },
  {
    id: "DG-02",
    question:
      "When triggering bulk replay of failed webhook events, should replay re-enable a disabled webhook automatically?",
    contextNote:
      "Prevents silent deadlocks after 90-second deploy outages [S-15, S-19].",
    relatedSignalIds: ["S-15", "S-17", "S-19"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Require Explicit Re-Enable Toggle Alongside Bulk Replay",
        nonGoalsToAdd: [
          "Do not silently re-enable disabled webhooks without an explicit user action.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a disabled webhook with failed events, When the user clicks 'Re-enable & Replay Failed', Then `disabledAt` is cleared and failed events from the selected window are re-enqueued in chronological order.",
        ],
        contractClause:
          "Require explicit confirmation to re-enable a disabled webhook before executing bulk DLQ replay.",
      },
      B: {
        label: "Auto-Reenable After 15-Minute Cooldown Health Probe",
        nonGoalsToAdd: [
          "Do not leave webhooks permanently disabled after transient 502 deploy windows without at least one automated probe.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a webhook disabled after 5xx exhaustion, When 15 minutes elapse and a probe succeeds with 2xx, Then the webhook reactivates and drains queued DLQ events.",
        ],
        contractClause:
          "Schedule a single 15-minute cooldown health probe before permanently disabling a webhook.",
      },
    },
  },
];

const CL03_BASE_SPEC: BaseSpecDraft = {
  problemStatement:
    "Enterprise and growth teams lose conversion and lead webhook events during deploy spikes and maintenance windows because `Dub-Signature` timestamps go stale across QStash retries [S-14, S-16], webhooks auto-disable without recovery [S-15], and `WebhookEventsLogs` lacks per-event or bulk replay plus signature diagnostics [S-17, S-18, S-19].",
  inScopeByTier: {
    A: [
      "Compute fresh `Dub-Signature` timestamps per delivery attempt [S-14, S-16].",
      "Add single-event Replay API and UI button plus attempt/timestamp diagnostics [S-17, S-18].",
    ],
    B: [
      "Persist dead-letter state and diagnostic status fields in `webhook.prisma` [S-15, S-17].",
      "Sign every QStash attempt and replay with fresh `Dub-Signature` timestamps [S-14, S-16].",
      "Add failed-status filters, bulk replay, and webhook reactivation in `WebhookEventsLogs` [S-15, S-18, S-19].",
    ],
    C: [
      "Expose `Dub-Signature` raw timestamp, attempt number, and failed-status filter in the logs UI [S-18].",
    ],
  },
  baseNonGoals: [
    "Do not replace Upstash QStash as the underlying webhook delivery transport.",
    "Do not change Stripe incoming webhook handler (`/api/stripe/webhook`).",
  ],
  edgeCases: [
    {
      scenario: "User clicks Replay twice rapidly on the same failed event",
      expectedHandling:
        "Attach idempotency key (`eventId + attemptWindow`) so duplicate QStash jobs are coalesced.",
      riskLevel: "medium",
      relatedSignalIds: ["S-17", "S-19"],
    },
    {
      scenario: "Bulk replay triggered on 1,000+ failed events during incident recovery",
      expectedHandling:
        "Rate-limit QStash enqueueing in paced batches so the customer's receiver is not DDoS'd.",
      riskLevel: "high",
      relatedSignalIds: ["S-14", "S-19"],
    },
  ],
  baseAcceptanceCriteria: [
    "Given a failed webhook delivery in `WebhookEventsLogs`, When the user clicks Replay, Then the event is re-signed and re-dispatched via QStash with an updated status entry [S-17].",
    "Given a failed delivery entry, When inspected in `WebhookEventsLogs`, Then the raw `Dub-Signature` timestamp and retry attempt number are visible [S-18].",
  ],
  baseExecutionContract: [
    "All outbound webhook requests must pass through `signWebhookPayload` (`apps/web/lib/webhook/signature.ts`).",
    "Enforce `withWorkspace` ownership checks on all `/api/webhooks/[webhookId]/*` routes.",
  ],
};

// --- CL-04 Solution Set ------------------------------------------------------

const CL04_OPTIONS: SolutionOption[] = [
  makeSolutionOption({
    tier: "A",
    archetype: "tactical_patch",
    title: "Cloudflare Proxy Header Preflight Detection & Actionable Domain Card Copy",
    tagline: "Low Blast Radius / Fast Ship",
    approachSummary:
      "Detects Cloudflare orange-cloud proxy headers (`cf-ray`, `server: cloudflare`) during `/api/domains/[slug]/verify` and replaces the generic 'Invalid Configuration' badge with step-by-step DNS-only (gray cloud) instructions.",
    architectureNotes: [
      "Inspect HTTP/TLS probe headers in `apps/web/lib/api/domains/cloudflare-dns.ts` and propagate `cloudflareProxied: true` from `verify-domain.ts`.",
      "Render an explicit Cloudflare orange-cloud diagnostic callout in `domain-card-status.tsx` explaining why ACME SSL loops occur.",
    ],
    impactedFiles: [
      {
        path: "apps/web/lib/api/domains/cloudflare-dns.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Probe target hostname for Cloudflare orange-cloud proxy headers and redirect loops.",
        symbols: ["inspectCloudflareProxyState"],
      },
      {
        path: "apps/web/lib/api/domains/verify-domain.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Return structured `cloudflare_proxy_detected` diagnostic status alongside Vercel domain checks.",
        symbols: ["verifyDomain"],
      },
      {
        path: "apps/web/ui/domains/domain-card-status.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Show clear 'Switch Cloudflare proxy to DNS-only (gray cloud)' remediation card.",
        symbols: ["DomainCardStatus"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-20", "S-21", "S-22"],
    deferredSignalIds: ["S-23", "S-24"],
    contradictionResolution:
      "Resolves user confusion [S-20, S-21] with automated preflight detection [S-22] while explicitly scoping out proxied WAF SSL termination [S-23, S-24].",
    tradeoffs: {
      pros: [
        "Ships quickly across 3 files with zero schema or middleware risk.",
        "Eliminates multi-hour support tickets over 'Pending Verification' [S-20].",
      ],
      cons: [
        "Enterprise IT teams requiring Cloudflare orange-cloud WAF [S-23] still must use a DNS-only CNAME.",
      ],
      risks: [
        "Some custom reverse-proxy setups may mask `server: cloudflare` headers.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "B",
    archetype: "architectural_fix",
    title: "Full Domain SSL Preflight Inspector + Enterprise Cloudflare Custom-SSL Guide",
    tagline: "Complete Fix — Preflight API, UI Records & SSL Diagnostics",
    approachSummary:
      "Adds a dedicated proxy & ACME preflight inspector across `/api/domains/[slug]/verify`, `ssl-status.ts`, and `domain-dns-records.tsx` with clear support for DNS-only CNAMEs and documented enterprise proxy bypass rules.",
    architectureNotes: [
      "Create `apps/web/lib/api/domains/proxy-preflight.ts` to test CNAME resolution, ACME `.well-known` reachability, and redirect-loop detection.",
      "Integrate preflight diagnostics into `apps/web/app/api/domains/[slug]/verify/route.ts`, `verify-domain.ts`, and `ssl-status.ts`.",
      "Update `domain-card-status.tsx` and `domain-dns-records.tsx` with one-click re-verify and Cloudflare SSL/TLS mode ('Full Strict' vs 'DNS Only') guidance.",
    ],
    impactedFiles: [
      {
        path: "apps/web/lib/api/domains/proxy-preflight.ts",
        isNewFile: true,
        changeType: "create",
        changeSummary:
          "Diagnostic utility checking CNAME target, Cloudflare proxy headers, and redirect loops.",
      },
      {
        path: "apps/web/app/api/domains/[slug]/verify/route.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Include `preflightDiagnostics` payload in verification response.",
        symbols: ["POST"],
      },
      {
        path: "apps/web/lib/api/domains/verify-domain.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Merge Vercel verification state with `proxy-preflight.ts` diagnostics.",
        symbols: ["verifyDomain"],
      },
      {
        path: "apps/web/lib/api/domains/cloudflare-dns.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Classify Cloudflare Flexible/Full/Proxied SSL mismatch modes.",
        symbols: ["inspectCloudflareProxyState"],
      },
      {
        path: "apps/web/lib/api/domains/ssl-status.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Expose granular ACME challenge failure causes.",
        symbols: ["getDomainSslStatus"],
      },
      {
        path: "apps/web/ui/domains/domain-card-status.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Display tailored Cloudflare remediation steps and redirect-loop status badge.",
        symbols: ["DomainCardStatus"],
      },
      {
        path: "apps/web/ui/domains/domain-dns-records.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Show explicit DNS-only (gray cloud) badge next to the required CNAME record row.",
        symbols: ["DomainDnsRecords"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-20", "S-21", "S-22", "S-23"],
    deferredSignalIds: ["S-24"],
    contradictionResolution:
      "Gives self-serve users instant gray-cloud preflight warnings [S-20, S-21, S-22] and equips enterprise IT with clear proxied-WAF carve-out diagnostics [S-23].",
    tradeoffs: {
      pros: [
        "Comprehensive preflight coverage across DNS, ACME, and Cloudflare TLS modes.",
      ],
      cons: [
        "Cannot bypass Cloudflare orange-cloud SSL constraints imposed by Vercel Domains without dedicated Cloudflare for SaaS custom hostnames.",
      ],
      risks: [
        "External HTTP probes during `/verify` must use a strict 3-second timeout to avoid slowing the endpoint.",
      ],
    },
  }),
  makeSolutionOption({
    tier: "C",
    archetype: "config_ux_guardrail",
    title: "Inline Cloudflare Gray-Cloud Warning in Domain DNS Records Table",
    tagline: "Config & UX Guardrail",
    approachSummary:
      "Updates `DomainDnsRecords` and `DomainCardStatus` with prominent Cloudflare DNS-only instructions and common `ERR_TOO_MANY_REDIRECTS` troubleshooting links without adding live HTTP proxy probing.",
    architectureNotes: [
      "Render an inline Cloudflare Proxy warning pill inside `domain-dns-records.tsx` and `domain-card-status.tsx`.",
    ],
    impactedFiles: [
      {
        path: "apps/web/ui/domains/domain-dns-records.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Add static 'Cloudflare users: set Proxy status to DNS only' callout on CNAME row.",
        symbols: ["DomainDnsRecords"],
      },
      {
        path: "apps/web/ui/domains/domain-card-status.tsx",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Link 'Invalid Configuration' badge to Cloudflare SSL/redirect troubleshooting checklist.",
        symbols: ["DomainCardStatus"],
      },
      {
        path: "apps/web/lib/api/domains/ssl-status.ts",
        isNewFile: false,
        changeType: "modify",
        changeSummary:
          "Include static remediation hint text when SSL status remains pending.",
        symbols: ["getDomainSslStatus"],
      },
    ],
    requiresMigration: false,
    touchesAuthOrBilling: false,
    resolvedSignalIds: ["S-20", "S-21"],
    deferredSignalIds: ["S-22", "S-23", "S-24"],
    tradeoffs: {
      pros: ["Zero backend latency or probe complexity."],
      cons: ["Does not automatically detect whether Cloudflare proxy is actually on [S-22]."],
      risks: ["Users who skip reading static DNS notes still hit redirect loops."],
    },
  }),
];

const CL04_GATES: DecisionGatePatch[] = [
  {
    id: "DG-01",
    question:
      "Should Dub block verification until Cloudflare orange-cloud proxy is disabled, or warn while allowing fallback SSL?",
    contextNote:
      "Addresses the tension between enterprise WAF mandates [S-23] and preventing SSL redirect loops [S-21, S-22].",
    relatedSignalIds: ["S-20", "S-21", "S-22", "S-23", "S-24"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Emit `cloudflare_proxy_detected` Diagnostic Warning (Non-Blocking)",
        nonGoalsToAdd: [
          "Do not build custom Cloudflare for SaaS proxy termination in this sprint.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a domain returning Cloudflare proxy headers on verification, When `/api/domains/[slug]/verify` completes, Then the UI surfaces a clear orange-cloud warning with DNS-only remediation steps without crashing verification.",
        ],
        contractClause:
          "Surface `cloudflare_proxy_detected` as an actionable diagnostic warning with a 3-second HTTP probe timeout.",
      },
      B: {
        label: "Fail Verification Explicitly Until Orange-Cloud Proxy Is Disabled",
        nonGoalsToAdd: [
          "Do not mark a Cloudflare-proxied domain as verified while ACME challenge probes detect interception.",
        ],
        acceptanceCriteriaToAdd: [
          "Given an orange-cloud proxied CNAME, When `/api/domains/[slug]/verify` runs, Then verification returns `verified: false` with error code `CLOUDFLARE_PROXY_ACTIVE` and highlights the gray-cloud toggle.",
        ],
        contractClause:
          "Fail domain verification cleanly with `CLOUDFLARE_PROXY_ACTIVE` when orange-cloud proxy headers intercept the ACME probe.",
      },
    },
  },
  {
    id: "DG-02",
    question:
      "Should `DomainDnsRecords` display provider-specific instructions automatically when Cloudflare nameservers are detected?",
    contextNote:
      "Reduces onboarding friction for non-Cloudflare DNS users while guiding Cloudflare users [S-20, S-22].",
    relatedSignalIds: ["S-20", "S-22"],
    defaultChoice: "A",
    options: {
      A: {
        label: "Auto-Highlight Cloudflare Steps Only When NS/Proxy Detected",
        nonGoalsToAdd: [
          "Do not clutter the DNS table with Cloudflare warnings for Route53 or Namecheap domains.",
        ],
        acceptanceCriteriaToAdd: [
          "Given a domain on Route53 nameservers, When viewing `DomainDnsRecords`, Then Cloudflare proxy warnings remain hidden; Given Cloudflare nameservers, Then the gray-cloud badge is highlighted.",
        ],
        contractClause:
          "Show Cloudflare gray-cloud remediation badges conditionally when Cloudflare DNS or proxy headers are detected.",
      },
      B: {
        label: "Always Show Compact Gray-Cloud Note Next to CNAME Target",
        nonGoalsToAdd: [
          "Do not perform extra NS lookups on initial domain page load.",
        ],
        acceptanceCriteriaToAdd: [
          "Given any unverified custom domain, When viewing `DomainDnsRecords`, Then a compact one-line 'Using Cloudflare? Set Proxy to DNS only' hint appears beneath the CNAME row.",
        ],
        contractClause:
          "Render a compact static Cloudflare DNS-only hint beneath the CNAME record row for unverified domains.",
      },
    },
  },
];

const CL04_BASE_SPEC: BaseSpecDraft = {
  problemStatement:
    "Users adding custom domains via Cloudflare orange-cloud proxy get stuck on 'Pending Verification' or hit `ERR_TOO_MANY_REDIRECTS` labeled generically as 'Invalid Configuration' [S-20, S-21], while teams ask for automated proxy preflight detection [S-22] or clarity on proxied WAF support [S-23, S-24].",
  inScopeByTier: {
    A: [
      "Detect Cloudflare orange-cloud proxy headers in `cloudflare-dns.ts` and `verify-domain.ts` [S-20, S-22].",
      "Replace generic error copy in `DomainCardStatus` with actionable gray-cloud instructions [S-21].",
    ],
    B: [
      "Add `proxy-preflight.ts` to probe CNAME, ACME `.well-known` reachability, and redirect loops [S-20, S-21, S-22].",
      "Expose diagnostics in `/api/domains/[slug]/verify` and render clear DNS-only guidance in `DomainCardStatus` and `DomainDnsRecords` [S-22, S-23].",
    ],
    C: [
      "Add inline Cloudflare gray-cloud guidance and redirect-loop troubleshooting in `DomainDnsRecords` and `DomainCardStatus` [S-20, S-21].",
    ],
  },
  baseNonGoals: [
    "Do not provision or pay for Cloudflare for SaaS custom hostnames inside Dub's infrastructure.",
    "Do not modify Edge redirect routing in `apps/web/middleware.ts`.",
  ],
  edgeCases: [
    {
      scenario: "Probe target domain times out or refuses TLS handshake during `/verify`",
      expectedHandling:
        "Abort HTTP probe at 3,000ms and fall back cleanly to standard DNS record verification.",
      riskLevel: "medium",
      relatedSignalIds: ["S-21", "S-22"],
    },
    {
      scenario: "Enterprise workspace requires Cloudflare orange-cloud WAF on root domain",
      expectedHandling:
        "Explain clearly in diagnostics that tracking subdomain (e.g. `go.domain.com`) should use DNS-only CNAME.",
      riskLevel: "low",
      relatedSignalIds: ["S-23", "S-24"],
    },
  ],
  baseAcceptanceCriteria: [
    "Given an unverified domain proxied through Cloudflare orange-cloud, When the user clicks Verify, Then the diagnostic card identifies Cloudflare proxy interception and instructs switching to DNS-only [S-20, S-21, S-22].",
  ],
  baseExecutionContract: [
    "Bound all external DNS/HTTP preflight probes with explicit timeouts (<= 3,000ms) and SSRF-safe domain validation.",
    "Keep `apps/web/lib/zod/schemas/domains.ts` domain validation intact.",
  ],
};

function buildSolutionSetDoc(
  cluster: OpportunityCluster,
  options: SolutionOption[],
  decisionGates: DecisionGatePatch[],
  baseSpecDraft: BaseSpecDraft,
): SolutionSetDoc {
  return {
    clusterId: cluster.id,
    clusterFingerprint: computeFingerprintSync(cluster),
    repoSnapshotPath: DEMO_DUB_SNAPSHOT_PATH,
    options,
    decisionGates,
    baseSpecDraft,
    createdAt: DEMO_CREATED_AT,
  };
}

const DEMO_SOLUTION_SETS_BY_CLUSTER_ID: Record<string, SolutionSetDoc> = {
  "CL-01": buildSolutionSetDoc(
    DEMO_CLUSTERS[0],
    CL01_OPTIONS,
    CL01_GATES,
    CL01_BASE_SPEC,
  ),
  "CL-02": buildSolutionSetDoc(
    DEMO_CLUSTERS[1],
    CL02_OPTIONS,
    CL02_GATES,
    CL02_BASE_SPEC,
  ),
  "CL-03": buildSolutionSetDoc(
    DEMO_CLUSTERS[2],
    CL03_OPTIONS,
    CL03_GATES,
    CL03_BASE_SPEC,
  ),
  "CL-04": buildSolutionSetDoc(
    DEMO_CLUSTERS[3],
    CL04_OPTIONS,
    CL04_GATES,
    CL04_BASE_SPEC,
  ),
};

// Initial partially-resolved Stage 5 spec on CL-01:
// Option B selected + DG-01: "B" resolved, DG-02 left unresolved -> 80% Readiness
// Clicking DG-02 in the UI visibly transitions Readiness from 80% -> 100% Agent Ready!
const INITIAL_CL01_COMPILED = compileInteractiveSpec({
  cluster: DEMO_CLUSTERS[0],
  signals: VERIFIED_DEMO_SIGNALS,
  options: CL01_OPTIONS,
  decisionGates: CL01_GATES,
  baseSpecDraft: CL01_BASE_SPEC,
  selectedOptionTier: "B",
  activeGateChoices: { "DG-01": "B" },
  repoFullName: "dubinc/dub",
});

const DEMO_COMPILED_SPECS_BY_CLUSTER_ID: Record<string, CompiledSpecDoc> = {
  "CL-01": {
    clusterId: "CL-01",
    selectedOptionTier: "B",
    activeGateChoices: { "DG-01": "B" },
    readinessScore: INITIAL_CL01_COMPILED.readiness.total,
    markdownSnapshot: INITIAL_CL01_COMPILED.agentSpecMarkdown,
    updatedAt: DEMO_UPDATED_AT,
  },
};

// ============================================================================
// 6. Exported Workspace & Snapshot Factory
// ============================================================================

const DEMO_WORKSPACE_DOC: WorkspaceDoc = {
  id: DEMO_WORKSPACE_ID,
  ownerType: "demo",
  ownerId: "signalspec-demo",
  name: "dubinc/dub",
  repos: [
    {
      repoFullName: "dubinc/dub",
      repoSource: "public",
      repoSnapshotPath: DEMO_DUB_SNAPSHOT_PATH,
      defaultBranch: DEMO_REPO_GRAPH.defaultBranch,
      addedAt: DEMO_CREATED_AT,
    },
  ],
  repoSource: "public",
  repoFullName: "dubinc/dub",
  repoSnapshotPath: DEMO_DUB_SNAPSHOT_PATH,
  activeLens: "balanced",
  latestRunId: DEMO_SIGNAL_RUN.id,
  expiresAt: null,
  createdAt: DEMO_CREATED_AT,
  updatedAt: DEMO_UPDATED_AT,
};

export const DEMO_DUB_WORKSPACE: HydratedWorkspacePayload = {
  workspace: DEMO_WORKSPACE_DOC,
  repoGraph: DEMO_REPO_GRAPH,
  repoGraphsByRepo: {
    "dubinc/dub": DEMO_REPO_GRAPH,
  },
  latestRun: DEMO_SIGNAL_RUN,
  feedbackBytesUsed: new TextEncoder().encode(DEMO_SIGNAL_RUN.rawInputTruncated)
    .byteLength,
  solutionSetsByClusterId: DEMO_SOLUTION_SETS_BY_CLUSTER_ID,
  compiledSpecsByClusterId: DEMO_COMPILED_SPECS_BY_CLUSTER_ID,
  background: {
    state: "idle",
    pendingCount: 0,
    lastProcessedAt: DEMO_UPDATED_AT,
    lastProcessedCount: VERIFIED_DEMO_SIGNALS.length,
    failedItemCount: 0,
    processingMode: "none",
    nextRunAt: null,
  },
  pendingCount: 0,
  storedCount: VERIFIED_DEMO_SIGNALS.length,
  retentionDays: 90,
  sinceLastVisit: {
    since: DEMO_CREATED_AT,
    newSignals: 9,
    newIssueIds: ["CL-04"],
    movedIssues: [{ id: "CL-02", fromRank: 3, toRank: 2 }],
    grownIssues: [{ id: "CL-01", addedSignals: 4 }],
  },
};

/**
 * Returns a fresh deep clone of the pre-indexed Path A `dubinc/dub` workspace
 * so client sessions can mutate lenses, overrides, and Decision Gates safely.
 */
export function createDemoDubWorkspaceSnapshot(): HydratedWorkspacePayload {
  return structuredClone(DEMO_DUB_WORKSPACE);
}
