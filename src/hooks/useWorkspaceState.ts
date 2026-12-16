'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ClusterMutationAction,
  DecisionChoice,
  HydratedWorkspacePayload,
  RepoGraph,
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
  rankClusters,
} from '@/lib/engine';

const PERSIST_DEBOUNCE_MS = 350;

type LoadStatus = 'loading' | 'ready' | 'error';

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

async function fetchWorkspace(workspaceId: string): Promise<HydratedWorkspacePayload> {
  const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
    cache: 'no-store',
    credentials: 'same-origin',
  });
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const message = typeof json === 'object' && json !== null ? (json as { error?: unknown }).error : null;
    throw new Error(typeof message === 'string' ? message : `Couldn't load workspace (HTTP ${res.status}).`);
  }
  return json as HydratedWorkspacePayload;
}

/**
 * Client workspace store: hydrated server payload + optimistic overlays
 * (lens, signal overrides, cluster mutations, spec selections) with every
 * derived value (ranking, E0, compiled spec, Agent Readiness) recomputed
 * instantly through the deterministic engine. `demo` workspaces never persist.
 */
export function useWorkspaceState(workspaceId: string, initialData?: HydratedWorkspacePayload) {
  const [data, setData] = useState<HydratedWorkspacePayload | null>(initialData ?? null);
  const [status, setStatus] = useState<LoadStatus>(initialData ? 'ready' : 'loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);

  const [activeLens, setLensState] = useState<StrategyLens>(initialData?.workspace.activeLens ?? 'balanced');
  const [signalOverrides, setSignalOverrides] = useState<Record<string, SignalUserOverrides>>({});
  const [clusterMutations, setClusterMutations] = useState<ClusterMutationAction[]>([]);
  const [specSelections, setSpecSelections] = useState<Record<string, SpecSelectionPatch>>({});
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);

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
    if (hasInitialData) return;
    let live = true;
    fetchWorkspace(workspaceId)
      .then((payload) => live && hydrate(payload))
      .catch((err: unknown) => {
        if (!live) return;
        setLoadError(err instanceof Error ? err.message : 'Couldn’t load workspace.');
        setStatus('error');
      });
    return () => {
      live = false;
    };
  }, [workspaceId, hasInitialData, hydrate]);

  const refreshWorkspace = useCallback(async () => {
    try {
      hydrate(await fetchWorkspace(workspaceId));
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Couldn’t refresh workspace.');
      setStatus('error');
    }
  }, [workspaceId, hydrate]);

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
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/overrides`, {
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
  }, [workspaceId]);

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

  // Latch the top-ranked cluster once; later lens switches never move the selection.
  if (selectedClusterId === null && rankedClusters.length > 0) {
    setSelectedClusterId(rankedClusters[0].clusterId);
  }

  const selectedCluster = useMemo(
    () => clusters.find((c) => c.id === selectedClusterId) ?? clusters.find((c) => c.id === rankedClusters[0]?.clusterId) ?? null,
    [clusters, rankedClusters, selectedClusterId],
  );
  const currentClusterId = selectedCluster?.id ?? null;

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

  const setRepoGraph = useCallback((repoGraph: RepoGraph) => {
    setData((prev) => (prev ? { ...prev, repoGraph } : prev));
  }, []);

  const setSignalRun = useCallback((latestRun: SignalRunDoc) => {
    setData((prev) => (prev ? { ...prev, latestRun, workspace: { ...prev.workspace, latestRunId: latestRun.id } } : prev));
    setSignalOverrides({});
    setClusterMutations([]);
    setSpecSelections({});
    setSelectedClusterId(null);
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
    loadError,
    syncError,
    workspace: data?.workspace ?? null,
    repoGraph: data?.repoGraph ?? null,
    latestRun: data?.latestRun ?? null,
    activeLens,
    clusters,
    selectedClusterId: currentClusterId,
    selectCluster: setSelectedClusterId,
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
    setRepoGraph,
    setSignalRun,
    upsertSolutionSet,
    refreshWorkspace,
  };
}

export type UseWorkspaceStateResult = ReturnType<typeof useWorkspaceState>;
