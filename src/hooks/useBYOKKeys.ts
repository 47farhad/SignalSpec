'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { BYOKClientSettings, LLMProviderId } from '@/types/signalspec';
import { DEFAULT_PROVIDER_MODELS, LLM_HEADERS } from '@/lib/constants';

export const BYOK_STORAGE_KEY = 'signalspec_byok_v1';
export const OPEN_BYOK_EVENT = 'signalspec:open-byok';
export const BYOK_CHANGED_EVENT = 'signalspec:byok-changed';

export interface OpenBYOKOptions {
  provider?: LLMProviderId;
}

function requestOverlay(eventName: string, detail?: OpenBYOKOptions): boolean {
  return !window.dispatchEvent(new CustomEvent(eventName, { cancelable: true, detail }));
}

/** Forbidden claude.ai consumer OAuth / session tokens (aligned with server-side guard). */
const FORBIDDEN_CONSUMER_OAUTH_PATTERNS: readonly RegExp[] = [
  /^sk-ant-oat/i,
  /^sk-ant-ort/i,
  /^sk-ant-sid/i,
  /sessionKey=sk-ant-sid/i,
  /CLAUDE_CODE_OAUTH_TOKEN/i,
];

export const CONSUMER_OAUTH_ERROR =
  'claude.ai consumer OAuth tokens (sk-ant-oat… / CLAUDE_CODE_OAUTH_TOKEN) are forbidden. Use an Anthropic Console API key (sk-ant-api…) instead.';

/** Client-side key validation; returns a human-readable error or `null` when acceptable. */
export function validateBYOKKey(apiKey: string): string | null {
  const key = apiKey.trim();
  if (!key) return null;
  const normalized = key.replace(/^Bearer\s+/i, '').trim();
  if (FORBIDDEN_CONSUMER_OAUTH_PATTERNS.some((rx) => rx.test(normalized))) {
    return CONSUMER_OAUTH_ERROR;
  }
  if (/\s/.test(key)) return 'API keys cannot contain whitespace.';
  return null;
}

export type SaveBYOKResult = { ok: true } | { ok: false; error: string };

function isProvider(value: unknown): value is LLMProviderId {
  return typeof value === 'string' && value in DEFAULT_PROVIDER_MODELS;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

/** Parses stored settings; accepts a passcode-only session (empty `apiKey`) or a keyless Vertex session. */
function parseSettings(raw: string | null): BYOKClientSettings | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    if (typeof value !== 'object' || value === null || !isProvider(value.provider)) return null;
    const isVertex = value.provider === 'vertex';
    const apiKey = !isVertex && typeof value.apiKey === 'string' ? value.apiKey : '';
    const demoPasscode = isVertex ? undefined : optionalString(value.demoPasscode);
    if (!apiKey && !demoPasscode && !isVertex) return null;
    return {
      provider: value.provider,
      apiKey,
      modelFast: optionalString(value.modelFast),
      modelDeep: optionalString(value.modelDeep),
      demoPasscode,
    };
  } catch {
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(BYOK_CHANGED_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(BYOK_CHANGED_EVENT, onChange);
  };
}

const getSnapshot = () => window.sessionStorage.getItem(BYOK_STORAGE_KEY);
const getServerSnapshot = () => null;

function notifyChanged(): void {
  window.dispatchEvent(new CustomEvent(BYOK_CHANGED_EVENT));
}

/** Stateless per-request LLM headers for a settings object (no hook required). */
export function buildHeadersFromSettings(settings: BYOKClientSettings | null): Record<string, string> {
  const headers: Record<string, string> = {};
  if (!settings) return headers;
  if (settings.provider === 'vertex') {
    headers[LLM_HEADERS.PROVIDER] = settings.provider;
  } else if (settings.apiKey) {
    headers[LLM_HEADERS.API_KEY] = settings.apiKey;
    headers[LLM_HEADERS.PROVIDER] = settings.provider;
  }
  if (settings.modelFast) headers[LLM_HEADERS.MODEL_FAST] = settings.modelFast;
  if (settings.modelDeep) headers[LLM_HEADERS.MODEL_DEEP] = settings.modelDeep;
  if (settings.demoPasscode && settings.provider !== 'vertex') headers[LLM_HEADERS.DEMO_PASSCODE] = settings.demoPasscode;
  return headers;
}

/**
 * BYOK credentials held exclusively in `sessionStorage` (never localStorage / cookies).
 * Every save / clear dispatches `signalspec:byok-changed`; the hook also follows `storage`.
 */
export function useBYOKKeys() {
  const raw = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const settings = useMemo(() => parseSettings(raw), [raw]);

  const saveSettings = useCallback((next: BYOKClientSettings): SaveBYOKResult => {
    const isVertex = next.provider === 'vertex';
    const apiKey = isVertex ? '' : next.apiKey.trim();
    const error = validateBYOKKey(apiKey);
    if (error) return { ok: false, error };
    const demoPasscode = isVertex ? undefined : optionalString(next.demoPasscode);
    if (!apiKey && !demoPasscode && !isVertex) return { ok: false, error: 'Enter an API key or a reviewer demo passcode.' };

    const clean: BYOKClientSettings = {
      provider: next.provider,
      apiKey,
      modelFast: optionalString(next.modelFast),
      modelDeep: optionalString(next.modelDeep),
      demoPasscode,
    };
    window.sessionStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(clean));
    notifyChanged();
    return { ok: true };
  }, []);

  const clearSettings = useCallback(() => {
    window.sessionStorage.removeItem(BYOK_STORAGE_KEY);
    notifyChanged();
  }, []);

  const buildLLMHeaders = useCallback(() => buildHeadersFromSettings(settings), [settings]);

  /** Asks a mounted `GlobalModalsHost` to open the BYOK modal; false if nobody claimed it. */
  const openBYOKModal = useCallback((options?: OpenBYOKOptions | unknown) => {
    const provider =
      typeof options === 'object' && options !== null && 'provider' in options && isProvider((options as { provider?: unknown }).provider)
        ? (options as { provider: LLMProviderId }).provider
        : undefined;
    return requestOverlay(OPEN_BYOK_EVENT, provider ? { provider } : undefined);
  }, []);

  return {
    settings,
    hasActiveKey: Boolean(settings?.apiKey) || settings?.provider === 'vertex',
    hasPasscode: Boolean(settings?.demoPasscode),
    saveSettings,
    clearSettings,
    buildLLMHeaders,
    openBYOKModal,
  };
}

export type UseBYOKKeysResult = ReturnType<typeof useBYOKKeys>;
