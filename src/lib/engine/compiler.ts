/**
 * Stage 5 Interactive Spec Compiler, Live Agent Readiness Gauge
 * & Dual Handoff Markdown / GitHub Issue URL Builder.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import { AGENT_READINESS_WEIGHTS } from "../constants";
import type {
  AgentReadinessBreakdown,
  BaseSpecDraft,
  CompiledSpecOutput,
  CompiledSpecSections,
  DecisionChoice,
  DecisionGatePatch,
  ImpactedFile,
  OpportunityCluster,
  SignalUnit,
  SolutionOption,
  SolutionOptionTier,
} from "../../types/signalspec";

// ============================================================================
// 1. Live Agent Readiness Score (0–100%)
// ============================================================================

/**
 * Deterministically computes the 0–100% Agent Readiness score:
 * - Option selected: +25
 * - All impacted file paths verified (and >= 1 impacted file): +20
 * - Resolved Decision Gates: +40 proportional (or +40 if 0 gates)
 * - Verified customer evidence AND acceptance criteria present: +15
 */
export function computeAgentReadiness(params: {
  selectedOption: SolutionOption | null;
  decisionGates: DecisionGatePatch[];
  activeGateChoices: Record<string, DecisionChoice>;
  verifiedSignalCount: number;
  acceptanceCriteriaCount: number;
}): AgentReadinessBreakdown {
  const {
    selectedOption,
    decisionGates,
    activeGateChoices,
    verifiedSignalCount,
    acceptanceCriteriaCount,
  } = params;

  const optionSelectedScore =
    selectedOption !== null ? AGENT_READINESS_WEIGHTS.OPTION_SELECTED : 0;

  const unverifiedPathsCount =
    selectedOption !== null
      ? selectedOption.impactedFiles.filter((f) => f.unverified === true).length
      : 0;

  const pathsVerifiedScore =
    selectedOption !== null &&
    selectedOption.impactedFiles.length > 0 &&
    unverifiedPathsCount === 0
      ? AGENT_READINESS_WEIGHTS.PATHS_VERIFIED
      : 0;

  const totalGatesCount = decisionGates.length;
  const resolvedGatesCount = decisionGates.filter((gate) => {
    const choice = activeGateChoices[gate.id];
    return choice === "A" || choice === "B";
  }).length;

  const decisionGatesScore =
    totalGatesCount === 0
      ? AGENT_READINESS_WEIGHTS.DECISION_GATES
      : Math.round(
          (AGENT_READINESS_WEIGHTS.DECISION_GATES * resolvedGatesCount) /
            totalGatesCount
        );

  const evidenceAndCriteriaScore =
    verifiedSignalCount > 0 && acceptanceCriteriaCount > 0
      ? AGENT_READINESS_WEIGHTS.EVIDENCE_AND_CRITERIA
      : 0;

  const rawTotal =
    optionSelectedScore +
    pathsVerifiedScore +
    decisionGatesScore +
    evidenceAndCriteriaScore;

  const total = Math.max(
    0,
    Math.min(AGENT_READINESS_WEIGHTS.MAX_SCORE, rawTotal)
  );

  return {
    total,
    optionSelectedScore,
    pathsVerifiedScore,
    decisionGatesScore,
    evidenceAndCriteriaScore,
    resolvedGatesCount,
    totalGatesCount,
    unverifiedPathsCount,
  };
}

// ============================================================================
// 2. Safe Pre-Filled GitHub Issue URL Builder
// ============================================================================

const VALID_REPO_FULL_NAME_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const MAX_GITHUB_ISSUE_URL_LENGTH = 6500;
const TRUNCATION_NOTICE =
  "\n\n---\n_Truncated to stay within GitHub URL limits. Download the full Engineering Handoff Packet from SignalSpec._";

function encodeGitHubIssueUrl(
  repoFullName: string,
  title: string,
  body: string,
  labels?: string[]
): string {
  const params = new URLSearchParams();
  params.set("title", title);
  params.set("body", body);

  if (labels && labels.length > 0) {
    const cleaned = labels.map((l) => l.trim()).filter(Boolean);
    if (cleaned.length > 0) {
      params.set("labels", cleaned.join(","));
    }
  }

  return `https://github.com/${repoFullName}/issues/new?${params.toString()}`;
}

/**
 * Builds a pre-filled GitHub New Issue URL for a valid `owner/repo`.
 * Returns `undefined` if `repoFullName` is invalid. Safely truncates the body
 * if the encoded URL would exceed 6,500 characters.
 */
export function buildGitHubIssueUrl(params: {
  repoFullName: string;
  title: string;
  bodyMarkdown: string;
  labels?: string[];
}): string | undefined {
  const repoFullName = params.repoFullName.trim();
  if (!VALID_REPO_FULL_NAME_REGEX.test(repoFullName)) {
    return undefined;
  }

  const title = params.title.trim() || "SignalSpec Engineering Handoff";
  const initialUrl = encodeGitHubIssueUrl(
    repoFullName,
    title,
    params.bodyMarkdown,
    params.labels
  );

  if (initialUrl.length <= MAX_GITHUB_ISSUE_URL_LENGTH) {
    return initialUrl;
  }

  // Binary search maximum body prefix length that fits with TRUNCATION_NOTICE
  let low = 0;
  let high = params.bodyMarkdown.length;
  let bestUrl = encodeGitHubIssueUrl(
    repoFullName,
    title,
    TRUNCATION_NOTICE.trim(),
    params.labels
  );

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidateBody = `${params.bodyMarkdown.slice(0, mid).trimEnd()}${TRUNCATION_NOTICE}`;
    const candidateUrl = encodeGitHubIssueUrl(
      repoFullName,
      title,
      candidateBody,
      params.labels
    );

    if (candidateUrl.length <= MAX_GITHUB_ISSUE_URL_LENGTH) {
      bestUrl = candidateUrl;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }

  return bestUrl;
}

// ============================================================================
// 3. Zero-Latency Interactive Spec Compiler (5-Section Agent Spec + Handoff)
// ============================================================================

function dedupeOrdered(items: string[]): string[] {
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

function sanitizeSlug(rawSlug: string, fallbackTitle: string): string {
  const cleaned = (rawSlug || fallbackTitle)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "signalspec-task";
}

function formatImpactedFileLine(file: ImpactedFile): string {
  const badge = file.isNewFile
    ? "[NEW FILE]"
    : file.unverified
      ? "[UNVERIFIED]"
      : "[VERIFIED]";
  const symbols =
    file.symbols && file.symbols.length > 0
      ? ` — symbols: ${file.symbols.map((s) => `\`${s}\``).join(", ")}`
      : "";
  return `- \`${file.path}\` ${badge} (${file.changeType}): ${file.changeSummary}${symbols}`;
}

interface ImpactedFileRepoGroup {
  repoLabel: string;
  files: ImpactedFile[];
}

function groupImpactedFilesByRepo(
  impactedFiles: ImpactedFile[],
  primaryRepoFullName?: string,
): ImpactedFileRepoGroup[] {
  const primary = primaryRepoFullName?.trim() || "";
  const groupsByKey = new Map<string, ImpactedFileRepoGroup>();
  const ordered: ImpactedFileRepoGroup[] = [];

  for (const file of impactedFiles) {
    const label = file.repoFullName?.trim() || primary || "Primary repository";
    const key = label.toLowerCase();
    let group = groupsByKey.get(key);
    if (!group) {
      group = { repoLabel: label, files: [] };
      groupsByKey.set(key, group);
      ordered.push(group);
    }
    group.files.push(file);
  }

  return ordered;
}

function appendImpactedFileLines(
  lines: string[],
  impactedFiles: ImpactedFile[],
  primaryRepoFullName?: string,
): void {
  const groups = groupImpactedFilesByRepo(impactedFiles, primaryRepoFullName);
  if (groups.length <= 1) {
    for (const file of impactedFiles) {
      lines.push(formatImpactedFileLine(file));
    }
    lines.push("");
    return;
  }

  for (const group of groups) {
    lines.push(`### ${group.repoLabel}`, "");
    for (const file of group.files) {
      lines.push(formatImpactedFileLine(file));
    }
    lines.push("");
  }
}

function formatSolutionArchitectureNarrative(
  selectedOption: SolutionOption | null
): string {
  if (!selectedOption) {
    return "No solution option selected yet. Choose Option A, B, or C to lock the target implementation architecture.";
  }

  const lines: string[] = [
    `**Option ${selectedOption.tier} — ${selectedOption.title}** (${selectedOption.tagline})`,
    "",
    selectedOption.approachSummary,
  ];

  if (selectedOption.contradictionResolution) {
    lines.push(
      "",
      `**Contradiction Resolution:** ${selectedOption.contradictionResolution}`
    );
  }

  if (selectedOption.architectureNotes.length > 0) {
    lines.push("", "**Architecture Notes:**");
    for (const note of selectedOption.architectureNotes) {
      lines.push(`- ${note}`);
    }
  }

  return lines.join("\n");
}

function renderAgentSpecMarkdown(params: {
  cluster: OpportunityCluster;
  slug: string;
  selectedOption: SolutionOption | null;
  verifiedClusterSignals: SignalUnit[];
  decisionGates: DecisionGatePatch[];
  activeGateChoices: Record<string, DecisionChoice>;
  readiness: AgentReadinessBreakdown;
  sections: CompiledSpecSections;
  repoFullName?: string;
}): string {
  const {
    cluster,
    slug,
    selectedOption,
    verifiedClusterSignals,
    decisionGates,
    activeGateChoices,
    readiness,
    sections,
    repoFullName,
  } = params;

  const lines: string[] = [
    `# Spec: ${cluster.title}`,
    "",
    `- **Cluster ID:** \`${cluster.id}\``,
    `- **Spec Path:** \`.claude/specs/${slug}.md\``,
    `- **Selected Option:** ${
      selectedOption
        ? `Option ${selectedOption.tier} — ${selectedOption.title} (${selectedOption.archetype})`
        : "Unselected"
    }`,
    `- **Agent Readiness:** ${readiness.total}% (${readiness.resolvedGatesCount}/${readiness.totalGatesCount} Decision Gates resolved)`,
    "",
  ];

  // Section 1
  lines.push("## 1. Problem Statement & Customer Evidence", "");
  lines.push(sections.problemStatement.trim(), "");

  if (verifiedClusterSignals.length > 0) {
    lines.push("### Verified Customer Quotes", "");
    for (const sig of verifiedClusterSignals) {
      const segTag = sig.segment === "enterprise" ? "Enterprise" : "Default";
      lines.push(
        `- **[${sig.id}]** (${sig.sourceLabel} · ${sig.type} · ${segTag}): "${sig.verbatimQuote}"`
      );
    }
    lines.push("");
  }

  // Section 2
  lines.push("## 2. Selected Solution Architecture & Impacted Files", "");
  lines.push(sections.solutionArchitecture, "");

  if (sections.impactedFiles.length > 0) {
    lines.push("### Impacted Files & Symbols", "");
    appendImpactedFileLines(lines, sections.impactedFiles, repoFullName);
  }

  // Section 3
  lines.push("## 3. Explicit Scope, Non-Goals & Execution Contract", "");
  lines.push("### In Scope", "");
  if (sections.inScope.length > 0) {
    for (const item of sections.inScope) {
      lines.push(`- ${item}`);
    }
  } else {
    lines.push("- Select a Solution Option to lock in-scope deliverables.");
  }
  lines.push("");

  lines.push("### Non-Goals (Strictly Out of Scope)", "");
  if (sections.nonGoals.length > 0) {
    for (const item of sections.nonGoals) {
      lines.push(`- ${item}`);
    }
  } else {
    lines.push("- None specified.");
  }
  lines.push("");

  lines.push("### Execution Contract", "");
  if (sections.executionContract.length > 0) {
    for (const clause of sections.executionContract) {
      lines.push(`- ${clause}`);
    }
  } else {
    lines.push("- Follow repository architectural guardrails without expanding scope.");
  }
  lines.push("");

  if (decisionGates.length > 0) {
    lines.push("### Decision Gate Selections", "");
    for (const gate of decisionGates) {
      const choice = activeGateChoices[gate.id];
      if (choice === "A" || choice === "B") {
        lines.push(
          `- **${gate.id}** (${gate.question}): **Option ${choice} — ${gate.options[choice].label}**`
        );
      } else {
        lines.push(`- **${gate.id}** (${gate.question}): _Unresolved_`);
      }
    }
    lines.push("");
  }

  // Section 4
  lines.push("## 4. Edge Cases & Failure Modes", "");
  if (sections.edgeCases.length > 0) {
    lines.push("| Risk | Scenario | Expected Handling | Evidence |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const ec of sections.edgeCases) {
      const citations =
        ec.relatedSignalIds && ec.relatedSignalIds.length > 0
          ? ec.relatedSignalIds.map((id) => `[${id}]`).join(" ")
          : "—";
      const safeScenario = ec.scenario.replace(/\|/g, "\\|");
      const safeHandling = ec.expectedHandling.replace(/\|/g, "\\|");
      lines.push(
        `| ${ec.riskLevel.toUpperCase()} | ${safeScenario} | ${safeHandling} | ${citations} |`
      );
    }
  } else {
    lines.push("- No edge cases documented.");
  }
  lines.push("");

  // Section 5
  lines.push("## 5. Testable Acceptance Criteria (Given / When / Then)", "");
  if (sections.acceptanceCriteria.length > 0) {
    for (const ac of sections.acceptanceCriteria) {
      lines.push(`- [ ] ${ac}`);
    }
  } else {
    lines.push("- [ ] No acceptance criteria defined yet.");
  }

  return lines.join("\n").trim() + "\n";
}

function renderEngineerHandoffMarkdown(params: {
  cluster: OpportunityCluster;
  selectedOption: SolutionOption | null;
  verifiedClusterSignals: SignalUnit[];
  decisionGates: DecisionGatePatch[];
  activeGateChoices: Record<string, DecisionChoice>;
  readiness: AgentReadinessBreakdown;
  sections: CompiledSpecSections;
  repoFullName?: string;
}): string {
  const {
    cluster,
    selectedOption,
    verifiedClusterSignals,
    decisionGates,
    activeGateChoices,
    readiness,
    sections,
    repoFullName,
  } = params;

  const lines: string[] = [
    `# Engineering Handoff: ${cluster.title}`,
    "",
    `> **Cluster:** \`${cluster.id}\` · **Readiness:** ${readiness.total}% · **Direction:** ${
      selectedOption
        ? `Option ${selectedOption.tier} — ${selectedOption.title}`
        : "Pending Option Selection"
    }`,
    "",
    "## Problem & Customer Evidence",
    "",
    sections.problemStatement.trim(),
    "",
  ];

  if (verifiedClusterSignals.length > 0) {
    for (const sig of verifiedClusterSignals) {
      lines.push(
        `- **[${sig.id}]** (${sig.sourceLabel}): "${sig.verbatimQuote}"`
      );
    }
    lines.push("");
  }

  lines.push("## Chosen Technical Approach & Files", "");
  if (selectedOption) {
    lines.push(
      `**Option ${selectedOption.tier} (${selectedOption.tagline}):** ${selectedOption.approachSummary}`,
      ""
    );
    if (sections.impactedFiles.length > 0) {
      appendImpactedFileLines(lines, sections.impactedFiles, repoFullName);
    }
  } else {
    lines.push("_No solution option selected yet._", "");
  }

  lines.push("## Scope Boundaries", "");
  if (sections.inScope.length > 0) {
    lines.push("**In Scope:**");
    for (const item of sections.inScope) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }
  if (sections.nonGoals.length > 0) {
    lines.push("**Non-Goals:**");
    for (const item of sections.nonGoals) {
      lines.push(`- ${item}`);
    }
    lines.push("");
  }

  if (decisionGates.length > 0) {
    lines.push("## Product & Architecture Decisions", "");
    for (const gate of decisionGates) {
      const choice = activeGateChoices[gate.id];
      if (choice === "A" || choice === "B") {
        const picked = gate.options[choice];
        lines.push(
          `- **${gate.id}:** ${gate.question} → **${picked.label}** (${picked.contractClause})`
        );
      } else {
        lines.push(`- **${gate.id} (OPEN):** ${gate.question} — needs decision`);
      }
    }
    lines.push("");
  }

  if (sections.edgeCases.length > 0) {
    lines.push("## Key Edge Cases", "");
    for (const ec of sections.edgeCases) {
      lines.push(
        `- **[${ec.riskLevel.toUpperCase()}]** ${ec.scenario} → ${ec.expectedHandling}`
      );
    }
    lines.push("");
  }

  lines.push("## Acceptance Criteria", "");
  if (sections.acceptanceCriteria.length > 0) {
    for (const ac of sections.acceptanceCriteria) {
      lines.push(`- [ ] ${ac}`);
    }
  } else {
    lines.push("- [ ] Add acceptance criteria before implementation.");
  }

  return lines.join("\n").trim() + "\n";
}

/**
 * Pure zero-latency client/server Stage 5 Spec Compiler.
 * Applies active Decision Gate patches deterministically in gate order,
 * computes Agent Readiness (0–100%), and produces both the 5-section coding-agent
 * spec and the human Engineering Handoff Packet + GitHub Issue URL.
 */
export function compileInteractiveSpec(params: {
  cluster: OpportunityCluster;
  signals: SignalUnit[];
  options: SolutionOption[];
  decisionGates: DecisionGatePatch[];
  baseSpecDraft: BaseSpecDraft;
  selectedOptionTier: SolutionOptionTier | null;
  activeGateChoices: Record<string, DecisionChoice>;
  repoFullName?: string;
}): CompiledSpecOutput {
  const {
    cluster,
    signals,
    options,
    decisionGates,
    baseSpecDraft,
    selectedOptionTier,
    activeGateChoices,
    repoFullName,
  } = params;

  const selectedOption =
    selectedOptionTier !== null
      ? (options.find((opt) => opt.tier === selectedOptionTier) ?? null)
      : null;

  const clusterSignalIdSet = new Set(cluster.signalIds);
  const verifiedClusterSignals = signals.filter((sig) => {
    const isExcluded = sig.userOverrides?.excluded ?? sig.excluded ?? false;
    return clusterSignalIdSet.has(sig.id) && sig.verified && !isExcluded;
  });

  // Collect deterministic Decision Gate patches in exact gate order
  const rawPatchedNonGoals: string[] = [];
  const rawPatchedAcceptanceCriteria: string[] = [];
  const rawPatchedContractClauses: string[] = [];

  for (const gate of decisionGates) {
    const choice = activeGateChoices[gate.id];
    if (choice !== "A" && choice !== "B") continue;
    const patch = gate.options[choice];
    rawPatchedNonGoals.push(...patch.nonGoalsToAdd);
    rawPatchedAcceptanceCriteria.push(...patch.acceptanceCriteriaToAdd);
    if (patch.contractClause.trim().length > 0) {
      rawPatchedContractClauses.push(patch.contractClause);
    }
  }

  const baseNonGoals = dedupeOrdered(baseSpecDraft.baseNonGoals);
  const baseAcceptanceCriteria = dedupeOrdered(
    baseSpecDraft.baseAcceptanceCriteria
  );
  const baseExecutionContract = dedupeOrdered(
    baseSpecDraft.baseExecutionContract
  );

  const baseNonGoalSet = new Set(baseNonGoals);
  const baseAcSet = new Set(baseAcceptanceCriteria);
  const baseContractSet = new Set(baseExecutionContract);

  const patchedNonGoals = dedupeOrdered(rawPatchedNonGoals).filter(
    (item) => !baseNonGoalSet.has(item)
  );
  const patchedAcceptanceCriteria = dedupeOrdered(
    rawPatchedAcceptanceCriteria
  ).filter((item) => !baseAcSet.has(item));
  const patchedContractClauses = dedupeOrdered(rawPatchedContractClauses).filter(
    (item) => !baseContractSet.has(item)
  );

  const nonGoals = dedupeOrdered([...baseNonGoals, ...patchedNonGoals]);
  const acceptanceCriteria = dedupeOrdered([
    ...baseAcceptanceCriteria,
    ...patchedAcceptanceCriteria,
  ]);
  const executionContract = dedupeOrdered([
    ...baseExecutionContract,
    ...patchedContractClauses,
  ]);

  const tierInScope =
    selectedOptionTier !== null
      ? baseSpecDraft.inScopeByTier[selectedOptionTier]
      : undefined;

  const inScope =
    tierInScope && tierInScope.length > 0
      ? dedupeOrdered(tierInScope)
      : selectedOption
        ? dedupeOrdered([
            selectedOption.approachSummary,
            ...selectedOption.architectureNotes,
          ])
        : [];

  const readiness = computeAgentReadiness({
    selectedOption,
    decisionGates,
    activeGateChoices,
    verifiedSignalCount: verifiedClusterSignals.length,
    acceptanceCriteriaCount: acceptanceCriteria.length,
  });

  const sections: CompiledSpecSections = {
    problemStatement: baseSpecDraft.problemStatement,
    solutionArchitecture: formatSolutionArchitectureNarrative(selectedOption),
    impactedFiles: selectedOption ? selectedOption.impactedFiles : [],
    inScope,
    nonGoals,
    patchedNonGoals,
    edgeCases: baseSpecDraft.edgeCases,
    acceptanceCriteria,
    patchedAcceptanceCriteria,
    executionContract,
    patchedContractClauses,
  };

  const slug = sanitizeSlug(cluster.slug, cluster.title);
  const cliCommand = `claude "Read and implement .claude/specs/${slug}.md, adhering strictly to all Non-Goals, Execution Contract clauses, and Given/When/Then Acceptance Criteria."`;

  const agentSpecMarkdown = renderAgentSpecMarkdown({
    cluster,
    slug,
    selectedOption,
    verifiedClusterSignals,
    decisionGates,
    activeGateChoices,
    readiness,
    sections,
    repoFullName,
  });

  const engineerHandoffMarkdown = renderEngineerHandoffMarkdown({
    cluster,
    selectedOption,
    verifiedClusterSignals,
    decisionGates,
    activeGateChoices,
    readiness,
    sections,
    repoFullName,
  });

  const githubIssueUrl = repoFullName
    ? buildGitHubIssueUrl({
        repoFullName,
        title: `[SignalSpec] ${cluster.title}`,
        bodyMarkdown: engineerHandoffMarkdown,
        labels: ["signalspec", cluster.dominantCapabilityRelation],
      })
    : undefined;

  return {
    clusterId: cluster.id,
    slug,
    title: cluster.title,
    selectedOptionTier,
    activeGateChoices: { ...activeGateChoices },
    readiness,
    sections,
    agentSpecMarkdown,
    engineerHandoffMarkdown,
    cliCommand,
    githubIssueUrl,
  };
}
