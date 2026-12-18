/**
 * SignalSpec Deterministic Core Engine Barrel Export.
 *
 * All modules exported here are strictly isomorphic (browser + server safe)
 * with zero Node.js built-in imports.
 */

export {
  CORPUS_ITEM_SEPARATOR,
  PayloadTooLargeError,
  utf8ByteLength,
  sha256HexSync,
  parseFeedbackCsv,
  formatStructuredRows,
  splitFeedbackItems,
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
  type MultiRepoPathVerificationOptions,
  normalizeRepoPath,
  levenshteinDistance,
  findClosestManifestPaths,
  verifyImpactedPaths,
  applyPathRepairs,
  verifyImpactedPathsAcrossRepos,
  applyPathRepairsAcrossRepos,
} from "./pathVerifier";

export {
  computeAgentReadiness,
  buildGitHubIssueUrl,
  compileInteractiveSpec,
} from "./compiler";

export {
  type MergeRepoManifestsOptions,
  qualifyRepoPath,
  parseRepoPath,
  isQualifiedRepoPath,
  mergeRepoManifests,
} from "./repoPaths";

export {
  type ExistingRepoSeed,
  type SuggestReposInput,
  type SuggestReposResult,
  tokenizeIdentifier,
  suggestRepos,
} from "./repoSuggester";
