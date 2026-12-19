import type { ProjectSignalMix, SignalType } from '@/types/signalspec';

export interface SignalTypeMeta {
  label: string;
  barClass: string;
  textClass: string;
}

export const SIGNAL_TYPE_ORDER: readonly SignalType[] = [
  'churn_risk',
  'blocker',
  'workflow_friction',
  'feature_request',
];

export const SIGNAL_TYPE_META: Record<SignalType, SignalTypeMeta> = {
  churn_risk: {
    label: 'Churn risk',
    barClass: 'bg-danger-solid',
    textClass: 'text-danger',
  },
  blocker: {
    label: 'Blocker',
    barClass: 'bg-warning-solid',
    textClass: 'text-warning',
  },
  workflow_friction: {
    label: 'Workflow friction',
    barClass: 'bg-info-solid',
    textClass: 'text-info',
  },
  feature_request: {
    label: 'Feature request',
    barClass: 'bg-fg-faint',
    textClass: 'text-fg-subtle',
  },
};

export const EMPTY_SIGNAL_MIX: ProjectSignalMix = {
  churn_risk: 0,
  blocker: 0,
  workflow_friction: 0,
  feature_request: 0,
  enterprise: 0,
};

export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

export function signalMixTotal(mix: ProjectSignalMix): number {
  return mix.churn_risk + mix.blocker + mix.workflow_friction + mix.feature_request;
}

export function sumSignalMix(mixes: readonly ProjectSignalMix[]): ProjectSignalMix {
  const total: ProjectSignalMix = { ...EMPTY_SIGNAL_MIX };
  for (const mix of mixes) {
    total.churn_risk += mix.churn_risk;
    total.blocker += mix.blocker;
    total.workflow_friction += mix.workflow_friction;
    total.feature_request += mix.feature_request;
    total.enterprise += mix.enterprise;
  }
  return total;
}

export function formatSignalMixTitle(mix: ProjectSignalMix): string {
  return SIGNAL_TYPE_ORDER.filter((type) => mix[type] > 0)
    .map((type) => `${mix[type]} ${SIGNAL_TYPE_META[type].label.toLowerCase()}`)
    .join(' · ');
}
