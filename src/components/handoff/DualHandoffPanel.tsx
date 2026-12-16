'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, Copy, Download, ExternalLink, Rocket, Terminal } from 'lucide-react';
import type {
  AuthMeResponse,
  CompiledSpecOutput,
  LocalBridgeLaunchRequest,
  LocalBridgeLaunchResponse,
  OpportunityCluster,
  RepoSource,
} from '@/types/signalspec';
import { Badge, Button, MonoText, SegmentedControl, buttonClasses, cn } from '@/components/ui';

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
    <Button
      size="sm"
      variant="secondary"
      onClick={onCopy}
      className={cn(done && 'border-line-strong text-fg')}
    >
      {done ? <Check className="size-3.5" aria-hidden="true" /> : <Copy className="size-3.5" aria-hidden="true" />}
      {done ? 'Copied' : label}
    </Button>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h3 className="text-2xs font-medium uppercase tracking-wider text-fg-subtle">{title}</h3>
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

  return (
    <div className={cn('rounded-xl border border-line bg-surface', className)}>
      <header className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <Terminal className="size-4 shrink-0 text-fg-subtle" aria-hidden="true" />
        <MonoText tone="muted" truncate className="min-w-0" title={specPath}>
          {specPath}
        </MonoText>
        <Badge tone="neutral" mono className="min-w-0 max-w-full" title={`${repoFullName} · ${repoSource}`}>
          <span className="truncate">
            {repoFullName} · {repoSource}
          </span>
        </Badge>
        <span className="ml-auto">
          {readiness.total >= 100 ? (
            <Badge tone="success">100% Agent Ready</Badge>
          ) : (
            <Badge tone="warning">
              {unresolved > 0
                ? `${unresolved} Decision Gate${unresolved === 1 ? '' : 's'} unresolved`
                : `${readiness.total}% ready`}
            </Badge>
          )}
        </span>
      </header>

      <div className="space-y-4 p-4">
        <SegmentedControl
          fullWidth
          aria-label="Handoff mode"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'agent', label: '1. Launch Coding Agent' },
            { value: 'engineer', label: '2. Hand Off to Engineer' },
          ]}
        />

        {mode === 'agent' ? (
          <>
            <Section title="Run locally">
              <div className="flex items-start gap-2 rounded-lg border border-line bg-canvas p-3">
                <code data-testid="cli-command" className="min-w-0 flex-1 break-all font-mono text-xs text-fg">
                  {compiledSpec.cliCommand}
                </code>
                <CopyButton
                  id="cli"
                  copied={copied}
                  label="Copy CLI Command"
                  onCopy={() => copy('cli', compiledSpec.cliCommand)}
                />
              </div>
            </Section>

            <Section title="Spec artifact">
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="primary" onClick={() => downloadMarkdown(`${slug}.md`, compiledSpec.agentSpecMarkdown)}>
                  <Download className="size-3.5" aria-hidden="true" />
                  Download {specPath}
                </Button>
                <CopyButton
                  id="spec"
                  copied={copied}
                  label="Copy Spec Markdown"
                  onCopy={() => copy('spec', compiledSpec.agentSpecMarkdown)}
                />
                <Button size="sm" variant="ghost" aria-expanded={previewOpen} onClick={() => setPreviewOpen((v) => !v)}>
                  <ChevronDown className={cn('size-3.5 transition-transform', previewOpen && 'rotate-180')} aria-hidden="true" />
                  Preview {specPath}
                </Button>
              </div>
              <p className="text-2xs text-fg-subtle">
                Save the download to <MonoText tone="subtle">{specPath}</MonoText> in your repo.
              </p>
              {previewOpen && (
                <pre
                  data-testid="spec-preview"
                  className="max-h-72 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-fg-muted"
                >
                  {compiledSpec.agentSpecMarkdown}
                </pre>
              )}
            </Section>

            <Section title="Local Agent Bridge">
              {bridge?.enabled && bridge.token ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="primary" disabled={busy} onClick={() => launch(false)}>
                      <Rocket className="size-3.5" aria-hidden="true" />
                      Launch via Local Agent Bridge
                    </Button>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => launch(true)}>
                      Write Spec Only (Dry Run)
                    </Button>
                  </div>
                  {bridgeResult && (
                    <p role="status" className="rounded-md border border-emerald-400/20 bg-emerald-400/10 px-3 py-2 text-xs text-emerald-300">
                      <MonoText tone="success">{bridgeResult.specFilePath}</MonoText>
                      {bridgeResult.pid !== undefined && <MonoText tone="success"> · pid {bridgeResult.pid}</MonoText>}
                      <span className="block">{bridgeResult.message}</span>
                    </p>
                  )}
                  {bridgeError && (
                    <p role="alert" className="rounded-md border border-rose-400/20 bg-rose-400/10 px-3 py-2 text-xs text-rose-300">
                      {bridgeError}
                    </p>
                  )}
                </div>
              ) : (
                <p className="rounded-md border border-line bg-canvas px-3 py-2 text-xs leading-relaxed text-fg-muted">
                  {bridge === null
                    ? 'Checking Local Agent Bridge…'
                    : 'Local Agent Bridge is opt-in for local development: set ENABLE_LOCAL_AGENT_BRIDGE=true and TARGET_REPO_DIR, and serve on 127.0.0.1. It is disabled on Cloud Run — copy the CLI command above instead.'}
                </p>
              )}
            </Section>

            <Section title="Production connectors">
              <ul className="space-y-1.5">
                {CONNECTORS.map((connector) => (
                  <li
                    key={connector.name}
                    className="flex items-center gap-3 rounded-lg border border-line bg-canvas px-3 py-2 opacity-60"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-[13px] font-medium text-fg">{connector.name}</p>
                      <p className="text-2xs text-fg-subtle">{connector.description}</p>
                    </div>
                    <Badge tone="neutral">Coming Soon</Badge>
                  </li>
                ))}
              </ul>
            </Section>
          </>
        ) : (
          <Section title="Engineering Handoff Packet">
            <pre
              data-testid="handoff-preview"
              className="max-h-80 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-canvas p-3 font-mono text-xs text-fg-muted"
            >
              {compiledSpec.engineerHandoffMarkdown}
            </pre>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton
                id="packet"
                copied={copied}
                label="Copy Engineer Packet"
                onCopy={() => copy('packet', compiledSpec.engineerHandoffMarkdown)}
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => downloadMarkdown(`${slug}-handoff.md`, compiledSpec.engineerHandoffMarkdown)}
              >
                <Download className="size-3.5" aria-hidden="true" />
                Download {slug}-handoff.md
              </Button>
              {compiledSpec.githubIssueUrl ? (
                <a
                  href={compiledSpec.githubIssueUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonClasses('secondary', 'sm')}
                >
                  <ExternalLink className="size-3.5" aria-hidden="true" />
                  Open Pre-Filled GitHub Issue
                </a>
              ) : (
                <span aria-disabled="true" className={cn(buttonClasses('secondary', 'sm'), 'pointer-events-none opacity-50')}>
                  Open Pre-Filled GitHub Issue
                </span>
              )}
            </div>
          </Section>
        )}
      </div>
    </div>
  );
}
