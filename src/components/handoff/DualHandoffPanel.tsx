'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, Download, ExternalLink, Rocket, Terminal } from 'lucide-react';
import type {
  AuthMeResponse,
  CompiledSpecOutput,
  ImpactedFile,
  LocalBridgeLaunchRequest,
  LocalBridgeLaunchResponse,
  OpportunityCluster,
  RepoSource,
} from '@/types/signalspec';
import { buildGitHubIssueUrl } from '@/lib/engine';
import { Badge, Button, MonoText, SegmentedControl, buttonClasses, cn } from '@/components/ui';
import { RepoChip, splitRepoPath } from '@/components/projects/RepoChip';

export interface DualHandoffPanelProps {
  workspaceId: string;
  repoFullName: string;
  repoSource: RepoSource;
  cluster: OpportunityCluster;
  compiledSpec: CompiledSpecOutput;
  className?: string;
}

type Mode = 'agent' | 'engineer';
type BridgeState = { enabled: boolean; token?: string } | null;

const CONNECTORS = [
  { name: 'Cursor Cloud Agents', description: 'Dispatch verified spec directly to a background Cursor agent branch' },
  { name: 'GitHub Issue @claude / @copilot Trigger', description: 'Create issue & auto-mention repo coding bot' },
  { name: 'Linear Agent Assignment', description: 'Sync spec & acceptance criteria to Linear issue' },
] as const;

function downloadMarkdown(filename: string, content: string) {
  if (typeof URL.createObjectURL !== 'function') return;
  const url = URL.createObjectURL(new Blob([content], { type: 'text/markdown;charset=utf-8' }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

/** Impacted files grouped by repo (first-seen order); the primary repo resolves unqualified paths. */
function groupByRepo(files: ImpactedFile[], primaryRepo: string): Array<[string, ImpactedFile[]]> {
  const groups = new Map<string, ImpactedFile[]>();
  for (const file of files) {
    const repo = splitRepoPath(file.path, primaryRepo, file.repoFullName).repoFullName;
    groups.set(repo, [...(groups.get(repo) ?? []), file]);
  }
  return [...groups];
}

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(key);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(null), 2000);
  }, []);
  return { copied, copy };
}

function CopyButton({
  id,
  copied,
  label,
  onCopy,
}: {
  id: string;
  copied: string | null;
  label: string;
  onCopy: () => void;
}) {
  const done = copied === id;
  return (
    <Button size="sm" variant="secondary" onClick={onCopy}>
      {done ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
      {done ? 'Copied' : label}
    </Button>
  );
}

/** Dark terminal well with a copyable command. Multi-repo issues render one per repo (`repo` set). */
function CliWell({
  command,
  copyId,
  copied,
  onCopy,
  repo,
}: {
  command: string;
  copyId: string;
  copied: string | null;
  onCopy: () => void;
  repo?: string;
}) {
  const done = copied === copyId;
  const label = repo ? `Copy CLI Command for ${repo}` : 'Copy CLI Command';
  return (
    <div className="flex items-start gap-3 rounded-xl bg-fg p-4">
      <span className="select-none font-mono text-[13px] text-white/40" aria-hidden="true">
        $
      </span>
      <code data-testid="cli-command" data-repo={repo} className="min-w-0 flex-1 break-all font-mono text-[13px] text-white/90">
        {command}
      </code>
      <Button size="sm" variant="ghost" onClick={onCopy} aria-label={done ? 'Copied' : label} className="-my-1 text-white/70 hover:bg-white/10 hover:text-white">
        {done ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
        {done ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-meta font-medium text-fg-subtle">{title}</h3>
      {children}
    </section>
  );
}

/** Dual Handoff Control Plane: launch a coding agent, or hand the packet to a human engineer. */
export function DualHandoffPanel({
  workspaceId,
  repoFullName,
  repoSource,
  cluster,
  compiledSpec,
  className,
}: DualHandoffPanelProps) {
  const [mode, setMode] = useState<Mode>('agent');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [bridge, setBridge] = useState<BridgeState>(null);
  const [busy, setBusy] = useState(false);
  const [bridgeResult, setBridgeResult] = useState<LocalBridgeLaunchResponse | null>(null);
  const [bridgeError, setBridgeError] = useState<string | null>(null);
  const { copied, copy } = useCopy();

  const { slug, readiness } = compiledSpec;
  const specPath = `.claude/specs/${slug}.md`;
  const unresolved = readiness.totalGatesCount - readiness.resolvedGatesCount;
  const repoGroups = groupByRepo(compiledSpec.sections.impactedFiles, repoFullName);
  const singleIssueUrl =
    repoGroups.length === 1 && repoGroups[0][0] && repoGroups[0][0] !== repoFullName
      ? buildGitHubIssueUrl({
          repoFullName: repoGroups[0][0],
          title: `[SignalSpec] ${compiledSpec.title}`,
          bodyMarkdown: compiledSpec.engineerHandoffMarkdown,
          labels: ['signalspec', cluster.dominantCapabilityRelation],
        })
      : compiledSpec.githubIssueUrl;

  useEffect(() => {
    let cancelled = false;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then((res) => res.json() as Promise<AuthMeResponse>)
      .then((me) => {
        if (!cancelled) setBridge({ enabled: me.localBridgeEnabled === true, token: me.localBridgeToken });
      })
      .catch(() => {
        if (!cancelled) setBridge({ enabled: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function launch(dryRun: boolean) {
    if (!bridge?.token) return;
    const body: LocalBridgeLaunchRequest = {
      workspaceId,
      clusterId: cluster.id,
      slug,
      specMarkdown: compiledSpec.agentSpecMarkdown,
      dryRun,
    };
    setBusy(true);
    setBridgeResult(null);
    setBridgeError(null);
    try {
      const res = await fetch('/api/local-bridge/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${bridge.token}` },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as LocalBridgeLaunchResponse | { error?: string };
      if (!res.ok || !('specFilePath' in json)) {
        setBridgeError(('error' in json && json.error) || `Launch failed (${res.status}).`);
      } else {
        setBridgeResult(json);
      }
    } catch {
      setBridgeError('Could not reach the Local Agent Bridge.');
    } finally {
      setBusy(false);
    }
  }

  const scrollToDecisions = () =>
    document.getElementById('chapter-decisions')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });

  return (
    <div className={cn('rounded-paper bg-surface shadow-paper', className)}>
      <header className="flex flex-wrap items-center gap-2 px-6 pb-2 pt-5">
        <Terminal className="size-4 shrink-0 text-fg-subtle" aria-hidden="true" />
        <MonoText tone="muted" truncate className="min-w-0 text-meta" title={`${specPath} · ${repoFullName} · ${repoSource}`}>
          {specPath}
        </MonoText>
        <span className="ml-auto">
          {readiness.total >= 100 ? (
            <Badge tone="success" dot>
              100% Agent Ready
            </Badge>
          ) : (
            <button type="button" onClick={scrollToDecisions} className="focus-ring rounded-full" title="Jump to decisions">
              <Badge tone="warning" dot>
                {unresolved > 0
                  ? `${unresolved} Decision Gate${unresolved === 1 ? '' : 's'} unresolved`
                  : `${readiness.total}% ready`}
              </Badge>
            </button>
          )}
        </span>
      </header>

      <div className="space-y-6 px-6 pb-6 pt-3">
        <SegmentedControl
          fullWidth
          size="lg"
          aria-label="Handoff mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'agent', label: '1. Launch Coding Agent', description: 'Run Claude Code against the compiled spec' },
            { value: 'engineer', label: '2. Hand Off to Engineer', description: 'Markdown packet or a pre-filled GitHub issue' },
          ]}
        />

        {mode === 'agent' ? (
          <>
            <div className="space-y-4">
              {repoGroups.length > 1 ? (
                <>
                  {repoGroups.map(([repo, files]) => {
                    const command = `claude "Implement the verified specification at ${specPath}. Only change files in ${repo}."`;
                    return (
                      <div key={repo} className="space-y-1.5">
                        <p className="flex items-center gap-2 text-meta text-fg-muted">
                          <RepoChip repoFullName={repo} />
                          <span>
                            {repo} · {files.length} {files.length === 1 ? 'file' : 'files'}
                          </span>
                        </p>
                        <CliWell repo={repo} copyId={`cli:${repo}`} copied={copied} command={command} onCopy={() => copy(`cli:${repo}`, command)} />
                      </div>
                    );
                  })}
                  <p className="text-meta text-fg-subtle">Save the spec in each repository, then run its command from that repo’s root.</p>
                </>
              ) : (
                <CliWell copyId="cli" copied={copied} command={compiledSpec.cliCommand} onCopy={() => copy('cli', compiledSpec.cliCommand)} />
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  aria-label={`Download ${specPath}`}
                  onClick={() => downloadMarkdown(`${slug}.md`, compiledSpec.agentSpecMarkdown)}
                >
                  <Download className="size-3.5" aria-hidden="true" />
                  Download
                </Button>
                <CopyButton id="spec" copied={copied} label="Copy markdown" onCopy={() => copy('spec', compiledSpec.agentSpecMarkdown)} />
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={previewOpen}
                  aria-label={`Preview ${specPath}`}
                  onClick={() => setPreviewOpen((v) => !v)}
                >
                  Preview
                  <ChevronDown className={cn('size-3.5 transition-transform', previewOpen && 'rotate-180')} aria-hidden="true" />
                </Button>
              </div>
              <p className="text-meta text-fg-subtle">
                Save to <MonoText tone="subtle">{specPath}</MonoText> in your repo.
              </p>
              {previewOpen && (
                <pre
                  data-testid="spec-preview"
                  className="max-h-80 overflow-auto whitespace-pre-wrap rounded-xl bg-surface-sunken p-4 font-mono text-meta text-fg-muted"
                >
                  {compiledSpec.agentSpecMarkdown}
                </pre>
              )}
            </div>

            <Section title="Run on this machine">
              {repoGroups.length > 1 ? (
                <p className="text-meta text-fg-subtle">The local bridge runs one repository at a time. Use the commands above.</p>
              ) : bridge?.enabled && bridge.token ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => launch(false)}>
                      <Rocket className="size-3.5" aria-hidden="true" />
                      Launch via Local Agent Bridge
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => launch(true)}>
                      Write Spec Only (Dry Run)
                    </Button>
                  </div>
                  {bridgeResult && (
                    <p role="status" className="rounded-lg bg-success-bg p-3 text-meta text-success">
                      <MonoText tone="success">{bridgeResult.specFilePath}</MonoText>
                      {bridgeResult.pid !== undefined && <MonoText tone="success"> · pid {bridgeResult.pid}</MonoText>}
                      <span className="block">{bridgeResult.message}</span>
                    </p>
                  )}
                  {bridgeError && (
                    <p role="alert" className="rounded-lg bg-danger-bg p-3 text-meta text-danger">
                      {bridgeError}
                    </p>
                  )}
                </div>
              ) : (
                <p className="text-meta text-fg-subtle">
                  {bridge === null
                    ? 'Checking Local Agent Bridge…'
                    : 'Off on hosted deployments. For local development set ENABLE_LOCAL_AGENT_BRIDGE=true and TARGET_REPO_DIR, and serve on 127.0.0.1. Use the CLI command above instead.'}
                </p>
              )}
            </Section>

            <Section title="More destinations">
              <ul className="divide-y divide-line">
                {CONNECTORS.map((connector) => (
                  <li key={connector.name} className="flex items-center gap-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] text-fg-muted">{connector.name}</p>
                      <p className="text-meta text-fg-subtle">{connector.description}</p>
                    </div>
                    <Badge tone="neutral">Coming Soon</Badge>
                  </li>
                ))}
              </ul>
            </Section>
          </>
        ) : (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              {repoGroups.length > 1 ? (
                repoGroups.map(([repo]) => (
                  <a
                    key={repo}
                    href={buildGitHubIssueUrl({
                      repoFullName: repo,
                      title: `[SignalSpec] ${compiledSpec.title}`,
                      bodyMarkdown: compiledSpec.engineerHandoffMarkdown,
                      labels: ['signalspec', cluster.dominantCapabilityRelation],
                    })}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={`Open Pre-Filled GitHub Issue in ${repo}`}
                    className={buttonClasses('primary', 'sm')}
                  >
                    <ExternalLink className="size-3.5" aria-hidden="true" />
                    Open GitHub issue in {repo.split('/')[1]}
                  </a>
                ))
              ) : singleIssueUrl ? (
                <a
                  href={singleIssueUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClasses('primary', 'sm')}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  Open Pre-Filled GitHub Issue
                </a>
              ) : (
                <span aria-disabled="true" className={cn(buttonClasses('primary', 'sm'), 'pointer-events-none opacity-50')}>
                  Open Pre-Filled GitHub Issue
                </span>
              )}
              <CopyButton
                id="packet"
                copied={copied}
                label="Copy Engineer Packet"
                onCopy={() => copy('packet', compiledSpec.engineerHandoffMarkdown)}
              />
              <Button
                size="sm"
                variant="secondary"
                aria-label={`Download ${slug}-handoff.md`}
                onClick={() => downloadMarkdown(`${slug}-handoff.md`, compiledSpec.engineerHandoffMarkdown)}
              >
                <Download className="size-3.5" aria-hidden="true" />
                Download
              </Button>
            </div>
            <pre
              data-testid="handoff-preview"
              className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-xl bg-surface-sunken p-4 font-mono text-meta text-fg-muted"
            >
              {compiledSpec.engineerHandoffMarkdown}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
