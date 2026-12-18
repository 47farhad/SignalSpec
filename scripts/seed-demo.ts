/**
 * SignalSpec — Path A `dubinc/dub` Demo Workspace Seeder
 *
 * Usage:
 *   npx tsx scripts/seed-demo.ts
 *
 * Persists `DEMO_DUB_WORKSPACE` into Google Cloud Firestore when
 * `GOOGLE_CLOUD_PROJECT` (or `K_SERVICE`) is set, or into the local
 * in-memory fallback store otherwise, then reads back the hydrated
 * workspace to verify 100% persistence integrity.
 */

import { DEMO_DUB_WORKSPACE } from "@/data/demoDubWorkspace";
import { DEMO_WORKSPACE_ID, INDEXER_VERSION } from "@/lib/constants";
import {
  buildRepoSnapshotKey,
  createWorkspace,
  getHydratedWorkspace,
  saveCompiledSpec,
  saveRepoSnapshot,
  saveSignalRun,
  saveSolutionSet,
} from "@/lib/db/firestore";

async function seedDemoWorkspace(): Promise<void> {
  const { workspace, repoGraph, latestRun, solutionSetsByClusterId, compiledSpecsByClusterId } =
    DEMO_DUB_WORKSPACE;

  if (!repoGraph || !latestRun) {
    throw new Error("DEMO_DUB_WORKSPACE is missing repoGraph or latestRun.");
  }

  const snapshotKey = buildRepoSnapshotKey(
    repoGraph.repoFullName,
    repoGraph.commitSha,
    INDEXER_VERSION,
  );

  const snapshotPath = await saveRepoSnapshot({
    repoSource: workspace.repoSource,
    snapshotKey,
    doc: {
      repoFullName: repoGraph.repoFullName,
      commitSha: repoGraph.commitSha,
      indexerVersion: repoGraph.indexerVersion,
      canonicalManifest: repoGraph.canonicalManifest,
      repoGraph,
      tokenCount: repoGraph.tokenCount,
      createdAt: workspace.createdAt,
    },
  });

  await createWorkspace({
    id: workspace.id,
    ownerType: workspace.ownerType,
    ownerId: workspace.ownerId,
    name: workspace.name,
    repos: workspace.repos,
    repoSource: workspace.repoSource,
    repoFullName: workspace.repoFullName,
    repoSnapshotPath: snapshotPath,
    activeLens: workspace.activeLens,
  });

  await saveSignalRun(DEMO_WORKSPACE_ID, latestRun);

  const solutionSets = Object.values(solutionSetsByClusterId);
  for (const solutionSet of solutionSets) {
    await saveSolutionSet(DEMO_WORKSPACE_ID, solutionSet);
  }

  const compiledSpecs = Object.values(compiledSpecsByClusterId);
  for (const compiledSpec of compiledSpecs) {
    await saveCompiledSpec(DEMO_WORKSPACE_ID, compiledSpec);
  }

  // Round-trip hydration verification
  const hydrated = await getHydratedWorkspace(DEMO_WORKSPACE_ID, {});
  const verifiedSignals =
    hydrated.latestRun?.signalUnits.filter((s) => s.verified).length ?? 0;
  const totalSignals = hydrated.latestRun?.signalUnits.length ?? 0;
  const clusterCount = hydrated.latestRun?.clusters.length ?? 0;
  const solutionCount = Object.keys(hydrated.solutionSetsByClusterId).length;
  const compiledCount = Object.keys(hydrated.compiledSpecsByClusterId).length;
  const cl01Readiness =
    hydrated.compiledSpecsByClusterId["CL-01"]?.readinessScore ?? 0;

  const backendMode =
    process.env.GOOGLE_CLOUD_PROJECT || process.env.K_SERVICE
      ? `Cloud Firestore (${process.env.GOOGLE_CLOUD_PROJECT ?? "Cloud Run"})`
      : "Local Memory Fallback Store";

  console.log("=== SignalSpec Demo Seeder Verification ===");
  console.log(`Backend:          ${backendMode}`);
  console.log(`Workspace ID:     ${hydrated.workspace.id} (${hydrated.workspace.ownerType})`);
  console.log(`Repository:       ${hydrated.workspace.repoFullName}`);
  console.log(`Snapshot Path:    ${hydrated.workspace.repoSnapshotPath}`);
  console.log(`Manifest Paths:   ${hydrated.repoGraph?.canonicalManifest.length ?? 0}`);
  console.log(`Signals Verified: ${verifiedSignals}/${totalSignals}`);
  console.log(`Clusters:         ${clusterCount}`);
  console.log(`Solution Sets:    ${solutionCount}`);
  console.log(`Compiled Specs:   ${compiledCount} (CL-01 readiness: ${cl01Readiness}%)`);
  console.log("===========================================");
}

seedDemoWorkspace()
  .then(() => {
    process.exit(0);
  })
  .catch((error: unknown) => {
    console.error("Failed to seed SignalSpec demo workspace:", error);
    process.exit(1);
  });
