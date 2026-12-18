'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClusterMutationAction,
  DecisionChoice,
  HydratedWorkspacePayload,
  SignalRunDoc,
  SignalUnit,
  SignalUserOverrides,
  SolutionOptionTier,
  SolutionSetDoc,
  SpecSelectionPatch,
  StrategyLens,
  WorkspaceOverridesPatchRequest,
} from '@/types/signalspec';
import {
  applyClusterMutations,
  compileInteractiveSpec,
  deduplicateSignals,
  getEffectiveSignal,
  mergeRepoManifests,
  rankClusters,
} from '@/lib/engine';

const PERSIST_DEBOUNCE_MS = 350;

type LoadStatus = 'loading' | 'ready' | 'error';

/** A failed project load, keeping the HTTP status so the shell can tell "not found" from "sign in again". */
class LoadError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
  ) {
    super(message);
  }
}

function mergePatch(a: WorkspaceOverridesPatchRequest, b: WorkspaceOverridesPatchRequest): WorkspaceOverridesPatchRequest {
  const merged: WorkspaceOverridesPatchRequest = { ...a };
  if (b.activeLens) merged.activeLens = b.activeLens;
  if (b.signalOverrides) {
    const next = { ...a.signalOverrides };
    for (const [id, patch] of Object.entries(b.signalOverrides)) next[id] = { ...next[id], ...patch };
    merged.signalOverrides = next;
  }
  if (b.clusterMutations) merged.clusterMutations = [...(a.clusterMutations ?? []), ...b.clusterMutations];
  if (b.specSelections) {
    const next = { ...a.specSelections };
    for (const [id, patch] of Object.entries(b.specSelections)) {
      const prev = next[id];
      next[id] = {
        ...prev,
        ...patch,
        ...(prev?.activeGateChoices || patch.activeGateChoices
          ? { activeGateChoices: { ...prev?.activeGateChoices, ...patch.activeGateChoices } }
          : {}),
      };
    }
    merged.specSelections = next;
  }
  return merged;
}

const toLoadError = (err: unknown, fallback: string) => (err instanceof LoadError ? err : new LoadError(fallback, 0));

async function fetchWorkspace(projectId: string): Promise<HydratedWorkspacePayload> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(projectId)}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof json === 'object' && json !== null ? (json as { error?: unknown }).error : null;
    throw new LoadError(typeof message === 'string' ? message : `Couldn’t load the project (HTTP ${res.status}).`, res.status);
  }
  return json as HydratedWorkspacePayload;
}

/**
 * Client project store: hydrated server payload + optimistic overlays
 * (lens, signal overrides, cluster mutations, spec selections) with every
 * derived value (ranking, E0, compiled spec, Agent Readiness) recomputed
 * instantly through the deterministic engine. `demo` projects never persist. The selected issue comes from the URL (`issueId`).
 */
export function useWorkspaceState(
  projectId: string,
  initialData?: HydratedWorkspacePayload,
  issueId?: string | null,
  enabled = true,
) {
  const [data, setData] = useState<HydratedWorkspacePayload | null>(initialData ?? null);
  const [status, setStatus] = useState<LoadStatus>(initialData ? 'ready' : 'loading');
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [activeLens, setLensState] = useState<StrategyLens>(initialData?.workspace.activeLens ?? 'balanced');
  const [signalOverrides, setSignalOverrides] = useState<Record<string, SignalUserOverrides>>({});
  const [clusterMutations, setClusterMutations] = useState<ClusterMutationAction[]>([]);
  const [specSelections, setSpecSelections] = useState<Record<string, SpecSelectionPatch>>({});

  const [isEvidenceDrawerOpen, setEvidenceOpen] = useState(false);
  const [highlightedSignalId, setHighlightedSignalId] = useState<string | null>(null);

  // ---- Load ---------------------------------------------------------------

  const hydrate = useCallback((payload: HydratedWorkspacePayload) => {
    setData(payload);
    setLensState(payload.workspace.activeLens);
    setSignalOverrides({});
    setClusterMutations([]);
    setSpecSelections({});
    setStatus('ready');
    setLoadError(null);
  }, []);

  const hasInitialData = initialData !== undefined;
  useEffect(() => {
    if (hasInitialData || !enabled) return;
    let live = true;
    fetchWorkspace(projectId)
      .then((payload) => live && hydrate(payload))
      .catch((err: unknown) => {
        if (!live) return;
        setLoadError(toLoadError(err, 'Couldn’t load the project.'));
        setStatus('error');
      });
    return () => {
      live = false;
    };
  }, [projectId, hasInitialData, enabled, hydrate]);

  const refreshWorkspace = useCallback(async () => {
    try {
      hydrate(await fetchWorkspace(projectId));
    } catch (err) {
      setLoadError(toLoadError(err, 'Couldn’t refresh the project.'));
      setStatus('error');
    }
  }, [projectId, hydrate]);

  const dataRef = useRef(data);
  useEffect(() => {
    dataRef.current = data;
  }, [data]);

  /**
   * Quiet background poll: re-hydrates only when a run finished since the last payload; otherwise merges the
   * status fields so in-flight local edits are untouched. Failures are ignored (the next poll retries).
   */
  const pollBackground = useCallback(async (): Promise<{ processed: boolean; count: number; paused: boolean } | null> => {
    try {
      const next = await fetchWorkspace(projectId);
      const prev = dataRef.current?.background;
      const processed = Boolean(next.background?.lastProcessedAt) && next.background.lastProcessedAt !== prev?.lastProcessedAt;
      if (processed) hydrate(next);
      else {
        const { background, pendingCount, storedCount, sinceLastVisit } = next;
        setData((cur) => (cur ? { ...cur, background, pendingCount, storedCount, sinceLastVisit } : cur));
      }
      return { processed, count: next.background?.lastProcessedCount ?? 0, paused: next.background?.state === 'paused' && prev?.state !== 'paused' };
    } catch {
      return null;
    }
  }, [projectId, hydrate]);

  // ---- Debounced persistence (non-demo workspaces only) -------------------

  const persistable = data !== null && data.workspace.ownerType !== 'demo';
  const persistableRef = useRef(persistable);
  useEffect(() => {
    persistableRef.current = persistable;
  }, [persistable]);

  const pendingRef = useRef<WorkspaceOverridesPatchRequest>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(async () => {
    timerRef.current = null;
    const patch = pendingRef.current;
    pendingRef.current = {};
    if (Object.keys(patch).length === 0 || !persistableRef.current) return;
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(projectId)}/overrides`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const json: unknown = await res.json().catch(() => null);
        const message = typeof json === 'object' && json !== null ? (json as { error?: unknown }).error : null;
        throw new Error(typeof message === 'string' ? message : `Couldn't save changes (HTTP ${res.status}).`);
      }
      setSyncError(null);
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : 'Couldn’t save changes.');
    }
  }, [projectId]);

  const queuePersist = useCallback(
    (patch: WorkspaceOverridesPatchRequest) => {
      if (!persistableRef.current) return;
      pendingRef.current = mergePatch(pendingRef.current, patch);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => void flush(), PERSIST_DEBOUNCE_MS);
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        void flush();
      }
    },
    [flush],
  );

  // ---- Deterministic derivations -----------------------------------------

  const effectiveSignals = useMemo<SignalUnit[]>(
    () =>
      (data?.latestRun?.signalUnits ?? []).map((signal) =>
        getEffectiveSignal(
          signalOverrides[signal.id]
            ? { ...signal, userOverrides: { ...signal.userOverrides, ...signalOverrides[signal.id] } }
            : signal,
        ),
      ),
    [data, signalOverrides],
  );

  const signalsById = useMemo(() => Object.fromEntries(effectiveSignals.map((s) => [s.id, s])), [effectiveSignals]);

  const dedupResult = useMemo(() => deduplicateSignals(effectiveSignals), [effectiveSignals]);

  const clusters = useMemo(() => {
    const base = data?.latestRun?.clusters ?? [];
    return clusterMutations.length > 0 ? applyClusterMutations(base, effectiveSignals, clusterMutations) : base;
  }, [data, effectiveSignals, clusterMutations]);

  const rankedClusters = useMemo(
    () => rankClusters(clusters, dedupResult.signals, activeLens),
    [clusters, dedupResult, activeLens],
  );

  // Selection is the URL's issue id; an id that no longer exists (e.g. after a re-run) selects nothing.
  const selectedCluster = useMemo(() => clusters.find((c) => c.id === issueId) ?? null, [clusters, issueId]);
  const currentClusterId = selectedCluster?.id ?? null;

  // Qualified `owner/repo:path` across repos; plain paths while the project has a single repo.
  const manifest = useMemo(() => {
    const byRepo = Object.fromEntries(Object.entries(data?.repoGraphsByRepo ?? {}).map(([repo, graph]) => [repo, graph.canonicalManifest]));
    return mergeRepoManifests(byRepo, { qualifySingleRepo: false });
  }, [data]);

  const selectedSolutionSet = currentClusterId ? (data?.solutionSetsByClusterId[currentClusterId] ?? null) : null;

  const compiledSpec = useMemo(() => {
    if (!selectedCluster || !selectedSolutionSet || !data) return null;
    const saved = data.compiledSpecsByClusterId[selectedCluster.id];
    const local = specSelections[selectedCluster.id];
    return compileInteractiveSpec({
      cluster: selectedCluster,
      signals: effectiveSignals,
      options: selectedSolutionSet.options,
      decisionGates: selectedSolutionSet.decisionGates,
      baseSpecDraft: selectedSolutionSet.baseSpecDraft,
      selectedOptionTier:
        local?.selectedOptionTier !== undefined ? local.selectedOptionTier : (saved?.selectedOptionTier ?? null),
      activeGateChoices: { ...saved?.activeGateChoices, ...local?.activeGateChoices },
      repoFullName: data.workspace.repoFullName,
    });
  }, [selectedCluster, selectedSolutionSet, data, effectiveSignals, specSelections]);

  // ---- Optimistic mutation actions ---------------------------------------

  const setActiveLens = useCallback(
    (lens: StrategyLens) => {
      setLensState(lens);
      queuePersist({ activeLens: lens });
    },
    [queuePersist],
  );

  const updateSignalOverride = useCallback(
    (signalId: string, patch: SignalUserOverrides) => {
      setSignalOverrides((prev) => ({ ...prev, [signalId]: { ...prev[signalId], ...patch } }));
      queuePersist({ signalOverrides: { [signalId]: patch } });
    },
    [queuePersist],
  );

  const applyClusterAction = useCallback(
    (action: ClusterMutationAction) => {
      setClusterMutations((prev) => [...prev, action]);
      queuePersist({ clusterMutations: [action] });
    },
    [queuePersist],
  );

  const patchSelection = useCallback(
    (clusterId: string, patch: SpecSelectionPatch) => {
      setSpecSelections((prev) => ({
        ...prev,
        [clusterId]: {
          ...prev[clusterId],
          ...patch,
          activeGateChoices: { ...prev[clusterId]?.activeGateChoices, ...patch.activeGateChoices },
        },
      }));
      queuePersist({ specSelections: { [clusterId]: patch } });
    },
    [queuePersist],
  );

  const selectOptionTier = useCallback(
    (clusterId: string, tier: SolutionOptionTier) => patchSelection(clusterId, { selectedOptionTier: tier }),
    [patchSelection],
  );

  const setGateChoice = useCallback(
    (clusterId: string, gateId: string, choice: DecisionChoice) =>
      patchSelection(clusterId, { activeGateChoices: { [gateId]: choice } }),
    [patchSelection],
  );

  // ---- Stream hydration setters ------------------------------------------

  const setSignalRun = useCallback((latestRun: SignalRunDoc | null) => {
    setData((prev) =>
      prev ? { ...prev, latestRun, workspace: { ...prev.workspace, latestRunId: latestRun?.id ?? null } } : prev,
    );
    setSignalOverrides({});
    setClusterMutations([]);
    setSpecSelections({});
  }, []);

  const upsertSolutionSet = useCallback((clusterId: string, solutionSet: SolutionSetDoc) => {
    setData((prev) =>
      prev ? { ...prev, solutionSetsByClusterId: { ...prev.solutionSetsByClusterId, [clusterId]: solutionSet } } : prev,
    );
  }, []);

  // ---- Evidence drawer ----------------------------------------------------

  const openEvidenceForSignal = useCallback((signalId: string) => {
    setHighlightedSignalId(signalId);
    setEvidenceOpen(true);
  }, []);
  const openEvidenceDrawer = useCallback(() => setEvidenceOpen(true), []);
  const closeEvidenceDrawer = useCallback(() => {
    setEvidenceOpen(false);
    setHighlightedSignalId(null);
  }, []);

  return {
    status,
    loadError: loadError?.message ?? null,
    syncError,
    workspace: data?.workspace ?? null,
    repoGraph: data?.repoGraph ?? null,
    repoGraphs: data?.repoGraphsByRepo ?? {},
    background: data?.background ?? null,
    pendingCount: data?.pendingCount ?? 0,
    storedCount: data?.storedCount ?? 0,
    retentionDays: data?.retentionDays ?? 90,
    sinceLastVisit: data?.sinceLastVisit ?? null,
    manifest,
    loadStatus: loadError?.httpStatus ?? null,
    latestRun: data?.latestRun ?? null,
    activeLens,
    clusters,
    selectedClusterId: currentClusterId,
    isEvidenceDrawerOpen,
    highlightedSignalId,
    openEvidenceForSignal,
    openEvidenceDrawer,
    closeEvidenceDrawer,
    effectiveSignals,
    signalsById,
    dedupResult,
    rankedClusters,
    selectedCluster,
    selectedSolutionSet,
    compiledSpec,
    setActiveLens,
    updateSignalOverride,
    applyClusterAction,
    selectOptionTier,
    setGateChoice,
    setSignalRun,
    upsertSolutionSet,
    refreshWorkspace,
    pollBackground,
  };
}

export type UseWorkspaceStateResult = ReturnType<typeof useWorkspaceState>;
