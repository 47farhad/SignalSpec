/**
 * Shared ingestion helpers: multi-repo mapped-module normalization, batching,
 * slug/ID formatting, dominant capability derivation, and LLM context resolution.
 */

import type { NextRequest } from "next/server";
import { INGEST_BATCH_LIMITS, LLM_HEADERS } from "@/lib/constants";
import { parseRepoPath, qualifyRepoPath, utf8ByteLength } from "@/lib/engine";
import {
  resolveAccountVertexContext,
  resolveBackgroundLLMContext,
} from "@/lib/llm/backgroundContext";
import {
  type LLMExecutionContext,
  LLMExecutionError,
  MissingLLMKeyError,
  resolveLLMExecutionContext,
  VertexPaymentRequiredError,
} from "@/lib/llm/structuredClient";
import { normalizeRepoPath } from "@/lib/repo/tierSelector";
import { redactSecrets } from "@/lib/security/crypto";
import type {
  BackgroundErrorCode,
  BackgroundProcessingError,
  BackgroundProcessingState,
  CapabilityRelation,
  FeedbackItemDoc,
  HydratedWorkspacePayload,
  RepoGraph,
  SignalUnit,
} from "@/types/signalspec";

export function sanitizeSlug(raw: string, fallbackIndex: number): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 62);
  if (/^[a-z0-9][a-z0-9-]{0,62}$/.test(cleaned)) {
    return cleaned;
  }
  return `cluster-${fallbackIndex + 1}`;
}

export function allocateUniqueSlug(
  raw: string,
  fallbackIndex: number,
  usedSlugs: Set<string>,
): string {
  let slug = sanitizeSlug(raw, fallbackIndex);
  if (usedSlugs.has(slug)) {
    let suffix = 2;
    while (usedSlugs.has(`${slug.slice(0, 58)}-${suffix}`)) {
      suffix++;
    }
    slug = `${slug.slice(0, 58)}-${suffix}`;
  }
  usedSlugs.add(slug);
  return slug;
}

export function dedupeStrings(items: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function formatSequenceId(prefix: "S" | "CL", seq: number): string {
  return `${prefix}-${String(seq).padStart(2, "0")}`;
}

export function parseSequenceNumber(id: string, prefix: "S" | "CL"): number {
  const rx = prefix === "S" ? /^S-(\d+)$/i : /^CL-(\d+)$/i;
  const m = rx.exec(id.trim());
  return m ? Number.parseInt(m[1], 10) : 0;
}

export function sortByNumericId<T extends { id: string }>(
  items: readonly T[],
  prefix: "S" | "CL",
): T[] {
  return [...items].sort((a, b) => {
    const na = parseSequenceNumber(a.id, prefix);
    const nb = parseSequenceNumber(b.id, prefix);
    if (na > 0 && nb > 0 && na !== nb) return na - nb;
    return a.id.localeCompare(b.id, "en");
  });
}

export function deriveDominantCapability(
  signalIds: readonly string[],
  signalMap: ReadonlyMap<string, SignalUnit>,
  fallback: CapabilityRelation,
): CapabilityRelation {
  const counts: Record<CapabilityRelation, number> = {
    bug_in_existing_flow: 0,
    missing_capability: 0,
    user_misunderstanding: 0,
  };
  for (const sid of signalIds) {
    const s = signalMap.get(sid);
    if (!s) continue;
    const rel = s.userOverrides?.capabilityRelation ?? s.capabilityRelation;
    counts[rel] = (counts[rel] ?? 0) + 1;
  }
  let best: CapabilityRelation = fallback;
  let max = 0;
  for (const rel of [
    "bug_in_existing_flow",
    "missing_capability",
    "user_misunderstanding",
  ] as const) {
    if (counts[rel] > max) {
      max = counts[rel];
      best = rel;
    }
  }
  return best;
}

export function collectIndexedRepoGraphs(
  hydrated: Pick<HydratedWorkspacePayload, "workspace" | "repoGraph" | "repoGraphsByRepo">,
): RepoGraph[] {
  const graphs: RepoGraph[] = [];
  const seen = new Set<string>();

  for (const ref of hydrated.workspace.repos) {
    const graph = hydrated.repoGraphsByRepo[ref.repoFullName];
    if (graph && !seen.has(ref.repoFullName.toLowerCase())) {
      graphs.push(graph);
      seen.add(ref.repoFullName.toLowerCase());
    }
  }
  for (const [repoName, graph] of Object.entries(hydrated.repoGraphsByRepo)) {
    if (!seen.has(repoName.toLowerCase())) {
      graphs.push(graph);
      seen.add(repoName.toLowerCase());
    }
  }
  if (graphs.length === 0 && hydrated.repoGraph) {
    graphs.push(hydrated.repoGraph);
  }
  return graphs;
}

/**
 * Normalizes LLM-produced `mappedModules` entries into canonical paths
 * (unqualified for single-repo projects; `owner/repo:path` for multi-repo projects).
 */
export function createMappedModuleNormalizer(params: {
  isMultiRepo: boolean;
  primaryRepoFullName: string;
  indexedRepoGraphs: RepoGraph[];
  projectRepoNames: string[];
}): (raw: string) => string {
  const { isMultiRepo, primaryRepoFullName, indexedRepoGraphs, projectRepoNames } =
    params;

  if (!isMultiRepo) {
    return (raw: string) => normalizeRepoPath(raw);
  }

  const canonicalRepoByLower = new Map<string, string>();
  for (const name of projectRepoNames) {
    if (name.trim()) canonicalRepoByLower.set(name.trim().toLowerCase(), name.trim());
  }
  for (const g of indexedRepoGraphs) {
    if (g.repoFullName.trim()) {
      canonicalRepoByLower.set(g.repoFullName.toLowerCase(), g.repoFullName);
    }
  }

  const reposByManifestPathLower = new Map<string, string[]>();
  const reposByModuleIdLower = new Map<string, string[]>();
  const addOwner = (map: Map<string, string[]>, key: string, repo: string) => {
    const arr = map.get(key);
    if (arr) {
      if (!arr.includes(repo)) arr.push(repo);
    } else {
      map.set(key, [repo]);
    }
  };

  for (const g of indexedRepoGraphs) {
    for (const p of g.canonicalManifest) {
      const norm = normalizeRepoPath(p);
      if (norm) addOwner(reposByManifestPathLower, norm.toLowerCase(), g.repoFullName);
    }
    for (const mod of g.moduleMap) {
      if (mod.id.trim()) {
        addOwner(reposByModuleIdLower, mod.id.trim().toLowerCase(), g.repoFullName);
      }
    }
  }

  const fallbackRepo =
    indexedRepoGraphs[0]?.repoFullName.trim() || primaryRepoFullName.trim() || "";

  return (raw: string): string => {
    const trimmed = raw.trim();
    if (!trimmed) return "";

    const parsed = parseRepoPath(trimmed);
    const relPath = parsed.path;
    if (!relPath) return "";

    let targetRepo: string | null =
      parsed.qualified && parsed.repoFullName
        ? (canonicalRepoByLower.get(parsed.repoFullName.toLowerCase()) ?? null)
        : null;
    if (!targetRepo) {
      const byPath = reposByManifestPathLower.get(relPath.toLowerCase());
      if (byPath && byPath.length === 1) {
        targetRepo = byPath[0];
      } else {
        const byMod = reposByModuleIdLower.get(relPath.toLowerCase());
        if (byMod && byMod.length === 1) {
          targetRepo = byMod[0];
        } else {
          targetRepo = fallbackRepo || null;
        }
      }
    }

    if (!targetRepo) return relPath;
    try {
      return qualifyRepoPath(targetRepo, relPath);
    } catch {
      return relPath;
    }
  };
}

/**
 * Splits pending items into sequential batches bounded by both item count and UTF-8 bytes.
 * A single item larger than `maxBytes` still forms a 1-item batch so it is never starved.
 */
export function batchPendingItems(
  items: readonly FeedbackItemDoc[],
  maxItems: number = INGEST_BATCH_LIMITS.MAX_ITEMS_PER_BATCH,
  maxBytes: number = INGEST_BATCH_LIMITS.MAX_BATCH_BYTES,
): FeedbackItemDoc[][] {
  const batches: FeedbackItemDoc[][] = [];
  let current: FeedbackItemDoc[] = [];
  let currentBytes = 0;

  for (const item of items) {
    const itemBytes = utf8ByteLength(item.scrubbedText || item.text) + 128;
    if (
      current.length > 0 &&
      (current.length >= maxItems || currentBytes + itemBytes > maxBytes)
    ) {
      batches.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(item);
    currentBytes += itemBytes;
  }
  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

/**
 * Interactive LLM context priority:
 *   1. Request `X-LLM-*` headers (or demo passcode / Vertex cookie) via `resolveLLMExecutionContext`
 *   2. Signed-in user's account saved key / Vertex entitlement via `resolveBackgroundLLMContext`
 *      (missing key), or just the account Vertex entitlement (`X-LLM-Provider: vertex` without cookie)
 *   3. Otherwise rethrows the original error
 * `viaAccount` is true only when the account fallback was used (never for session `X-LLM-*` keys).
 */
export async function resolveInteractiveLLMContext(
  req: NextRequest,
  githubUserId?: string,
): Promise<{ ctx: LLMExecutionContext; viaAccount: boolean }> {
  try {
    return { ctx: await resolveLLMExecutionContext(req), viaAccount: false };
  } catch (err) {
    if (githubUserId) {
      const accountCtx =
        err instanceof MissingLLMKeyError
          ? await resolveBackgroundLLMContext(githubUserId)
          : err instanceof VertexPaymentRequiredError
            ? await resolveAccountVertexContext(githubUserId, {
                fast: req.headers.get(LLM_HEADERS.MODEL_FAST)?.trim(),
                deep: req.headers.get(LLM_HEADERS.MODEL_DEEP)?.trim(),
              })
            : null;
      if (accountCtx) return { ctx: accountCtx, viaAccount: true };
    }
    throw err;
  }
}

export function classifyBackgroundError(
  err: unknown,
  nowMs: number,
): {
  state: BackgroundProcessingState;
  lastError: BackgroundProcessingError;
  retryAt: string | null;
} {
  const at = new Date(nowMs).toISOString();
  const message = redactSecrets(
    err instanceof Error ? err.message : "Background processing failed.",
  );

  let code: BackgroundErrorCode = "PROVIDER_ERROR";
  let state: BackgroundProcessingState = "retrying";

  if (err instanceof VertexPaymentRequiredError) {
    code = "VERTEX_EXPIRED";
    state = "paused";
  } else if (err instanceof LLMExecutionError) {
    if (err.code === "LLM_AUTH_ERROR") {
      code = "KEY_INVALID";
      state = "paused";
    } else if (err.code === "LLM_RATE_LIMITED") {
      code = "RATE_LIMITED";
      state = "retrying";
    }
  }

  return {
    state,
    lastError: { code, message, at },
    retryAt:
      state === "retrying"
        ? new Date(nowMs + INGEST_BATCH_LIMITS.TRANSIENT_RETRY_DELAY_MS).toISOString()
        : null,
  };
}

/**
 * Combines an optional caller `AbortSignal` with an optional absolute `deadlineMs`
 * epoch timestamp into a single `AbortSignal` that aborts when either triggers.
 * Call `cleanup()` in a `finally` block to clear the timer and listener.
 */
export function createRunAbortSignal(
  externalSignal?: AbortSignal,
  deadlineMs?: number,
): { signal: AbortSignal | undefined; cleanup: () => void } {
  if (!externalSignal && deadlineMs === undefined) {
    return { signal: undefined, cleanup: () => {} };
  }
  if (deadlineMs === undefined) {
    return { signal: externalSignal, cleanup: () => {} };
  }

  const controller = new AbortController();
  const abort = (reason?: unknown) => {
    if (!controller.signal.aborted) controller.abort(reason);
  };
  if (externalSignal?.aborted) {
    abort(externalSignal.reason);
    return { signal: controller.signal, cleanup: () => {} };
  }
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) {
    abort(new Error("Ingestion deadline exceeded."));
    return { signal: controller.signal, cleanup: () => {} };
  }

  const onExternalAbort = () => abort(externalSignal?.reason);
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  const timer = setTimeout(
    () => abort(new Error("Ingestion deadline exceeded.")),
    remaining,
  );
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}
