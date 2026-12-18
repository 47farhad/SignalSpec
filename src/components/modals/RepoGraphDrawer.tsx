'use client';

import { useState, type ReactNode } from 'react';
import type { ModuleLayer, RepoGraph } from '@/types/signalspec';
import { STAGE_0_LIMITS } from '@/lib/constants';
import { Badge, DrawerShell, Input, MonoText, ProgressBar, SegmentedControl, type BadgeTone } from '@/components/ui';

export interface RepoGraphDrawerProps {
  open: boolean;
  onClose: () => void;
  repoGraph: RepoGraph | null;
}

type Tab = 'capabilities' | 'modules' | 'data' | 'manifest';

const LAYER_LABELS: Record<ModuleLayer, string> = {
  frontend: 'Frontend',
  backend: 'Backend',
  database: 'Database',
  auth_billing: 'Auth / Billing',
  shared: 'Shared',
  infra: 'Infra',
};

const LAYER_TONES: Partial<Record<ModuleLayer, BadgeTone>> = { auth_billing: 'warning' };

const BUDGET = STAGE_0_LIMITS.TOKEN_BUDGET_HARD_CEILING;

function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="mb-2 text-meta font-medium text-fg-subtle">{children}</h3>;
}

export function RepoGraphDrawer({ open, onClose, repoGraph }: RepoGraphDrawerProps) {
  const [tab, setTab] = useState<Tab>('capabilities');
  const [filter, setFilter] = useState('');

  if (!repoGraph) {
    return (
      <DrawerShell open={open} onClose={onClose} title="RepoGraph" description="No snapshot indexed yet.">
        <p className="text-meta text-fg-subtle">Index the repository to build the product capability and module map.</p>
      </DrawerShell>
    );
  }

  const { productCapabilityMap: capabilities } = repoGraph;
  const manifestQuery = filter.trim().toLowerCase();
  const manifest = manifestQuery
    ? repoGraph.canonicalManifest.filter((p) => p.toLowerCase().includes(manifestQuery))
    : repoGraph.canonicalManifest;
  const budgetPct = Math.min(100, (repoGraph.tokenCount / BUDGET) * 100);

  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      width="xl"
      title={<span className="font-mono">{repoGraph.repoFullName}</span>}
      meta={<Badge mono>{repoGraph.defaultBranch}</Badge>}
      description={`Product map built from the repository (indexer ${repoGraph.indexerVersion})`}
    >
      <div className="flex flex-col gap-6">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-[auto_auto_1fr]">
          <div className="flex flex-col gap-1">
            <dt className="text-meta text-fg-subtle">Commit</dt>
            <dd>
              <MonoText className="text-[13px]" title={repoGraph.commitSha}>
                {repoGraph.commitSha.slice(0, 7)}
              </MonoText>
            </dd>
          </div>
          <div className="flex flex-col gap-1">
            <dt className="text-meta text-fg-subtle">Files</dt>
            <dd>
              <MonoText className="text-[13px]">{repoGraph.canonicalManifest.length.toLocaleString('en-US')}</MonoText>
            </dd>
          </div>
          <div className="col-span-2 flex min-w-0 flex-col gap-1 sm:col-span-1">
            <dt className="text-meta text-fg-subtle">Token budget</dt>
            <dd className="flex flex-col gap-1.5">
              <MonoText className="text-meta">
                {repoGraph.tokenCount.toLocaleString('en-US')} <span className="text-fg-subtle">/ {BUDGET.toLocaleString('en-US')}</span>
              </MonoText>
              <ProgressBar value={budgetPct} tone={budgetPct >= 90 ? 'warning' : 'info'} label="Stage 0 token budget" className="[&>div:first-child]:sr-only" />
            </dd>
          </div>
        </dl>

        <SegmentedControl
          aria-label="RepoGraph sections"
          size="sm"
          fullWidth
          value={tab}
          onChange={setTab}
          options={[
            { value: 'capabilities', label: 'Capabilities', badge: capabilities.currentCapabilities.length },
            { value: 'modules', label: 'Modules', badge: repoGraph.moduleMap.length },
            { value: 'data', label: 'Data & Guardrails' },
            { value: 'manifest', label: 'Manifest', badge: repoGraph.canonicalManifest.length },
          ]}
        />

        {tab === 'capabilities' && (
          <section aria-label="Product Capability Map" className="flex flex-col gap-5">
            <p className="text-body text-fg-muted">{capabilities.productSummary}</p>
            <div>
              <SectionTitle>Current capabilities</SectionTitle>
              <ul className="flex flex-col divide-y divide-line">
                {capabilities.currentCapabilities.map((cap) => (
                  <li key={cap.area} className="flex flex-col gap-1 py-2.5 first:pt-0">
                    <span className="text-[13px] font-medium text-fg">{cap.area}</span>
                    <span className="text-body text-fg-muted">{cap.summary}</span>
                    {cap.relatedPaths.length > 0 && (
                      <MonoText tone="subtle" className="break-all text-meta">
                        {cap.relatedPaths.join(' · ')}
                      </MonoText>
                    )}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <SectionTitle>Explicit non-capabilities</SectionTitle>
              <ul className="flex flex-col gap-1.5 text-body text-fg-muted">
                {capabilities.explicitNonCapabilities.map((item) => (
                  <li key={item} className="flex gap-2">
                    <span className="mt-[9px] size-1 shrink-0 rounded-full bg-fg-faint" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {tab === 'modules' && (
          <ul aria-label="Module Map" className="flex flex-col divide-y divide-line">
            {repoGraph.moduleMap.map((mod) => (
              <li key={mod.id} className="py-2.5">
                <details>
                  <summary className="focus-ring flex cursor-pointer list-none items-center gap-2 rounded">
                    <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-fg">{mod.name}</span>
                    <Badge tone={LAYER_TONES[mod.layer] ?? 'neutral'}>{LAYER_LABELS[mod.layer]}</Badge>
                    <Badge mono>{mod.paths.length} files</Badge>
                  </summary>
                  <div className="mt-2 flex flex-col gap-2">
                    <MonoText tone="subtle">{mod.id}</MonoText>
                    <p className="text-body text-fg-muted">{mod.responsibility}</p>
                    {mod.keyExportsOrRoutes && mod.keyExportsOrRoutes.length > 0 && (
                      <MonoText tone="muted" className="break-all">
                        {mod.keyExportsOrRoutes.join(' · ')}
                      </MonoText>
                    )}
                    <ul className="flex flex-col gap-0.5">
                      {mod.paths.map((path) => (
                        <li key={path}>
                          <MonoText tone="subtle" className="break-all">
                            {path}
                          </MonoText>
                        </li>
                      ))}
                    </ul>
                  </div>
                </details>
              </li>
            ))}
          </ul>
        )}

        {tab === 'data' && (
          <section aria-label="Data Model and Guardrails" className="flex flex-col gap-5">
            <div>
              <SectionTitle>Data model</SectionTitle>
              <p className="text-body text-fg-muted">{repoGraph.dataModelSummary}</p>
            </div>
            <div>
              <SectionTitle>Architectural guardrails</SectionTitle>
              <ul className="flex flex-col gap-1.5 text-body text-fg-muted">
                {repoGraph.architecturalGuardrails.map((rule) => (
                  <li key={rule} className="flex gap-2">
                    <span className="mt-[9px] size-1 shrink-0 rounded-full bg-fg-faint" aria-hidden="true" />
                    {rule}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        {tab === 'manifest' && (
          <section aria-label="Canonical Manifest" className="flex flex-col gap-2">
            <Input
              mono
              aria-label="Filter manifest paths"
              placeholder="Filter paths"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <MonoText tone="subtle" className="text-meta">
              {manifest.length} / {repoGraph.canonicalManifest.length} paths
            </MonoText>
            <ul className="max-h-[50vh] overflow-y-auto rounded-xl bg-surface-sunken px-4 py-3">
              {manifest.map((path) => (
                <li key={path}>
                  <MonoText tone="muted" className="break-all leading-5">
                    {path}
                  </MonoText>
                </li>
              ))}
              {manifest.length === 0 && (
                <li className="py-1 text-meta text-fg-subtle">
                  No paths match <MonoText tone="muted">{filter.trim()}</MonoText>.
                </li>
              )}
            </ul>
          </section>
        )}
      </div>
    </DrawerShell>
  );
}
