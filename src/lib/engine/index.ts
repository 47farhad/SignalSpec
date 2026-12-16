/**
 * SignalSpec Deterministic Core Engine Barrel Export.
 *
 * All modules exported here are strictly isomorphic (browser + server safe)
 * with zero Node.js built-in imports.
 */

export {
  PayloadTooLargeError,
  sha256HexSync,
  parseFeedbackCsv,
  scrubFeedbackInput,
  mapScrubbedSpanToRaw,
  tokenJaccardSimilarity,
  deduplicateSignals,
} from "./deduper";

export {
  type UnverifiedSignalCandidate,
  verifySignalUnits,
  quarantineUnverifiedSignals,
} from "./verifier";

export {
  getEffectiveSignal,
  computeProvisionalEffort,
  computeVerifiedEffort,
  scoreCluster,
  rankClusters,
  applyClusterMutations,
} from "./scorer";

export {
  normalizeRepoPath,
  levenshteinDistance,
  findClosestManifestPaths,
  verifyImpactedPaths,
  applyPathRepairs,
} from "./pathVerifier";

export {
  computeAgentReadiness,
  buildGitHubIssueUrl,
  compileInteractiveSpec,
} from "./compiler";
