'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { SSEEvent } from '@/types/signalspec';
import { useBYOKKeys } from './useBYOKKeys';

export type SSEProgress = Extract<SSEEvent, { event: 'progress' }>['data'];
export type SSEStreamError = Extract<SSEEvent, { event: 'error' }>['data'] & { status?: number };
export type SSECompleteData = Extract<SSEEvent, { event: 'complete' }>['data'];

export interface CompletedStage {
  stage: string;
  cacheHit: boolean;
}

export interface RunStreamOptions {
  /** Extra headers; merged over `Content-Type` and the BYOK `X-LLM-*` headers. */
  headers?: Record<string, string>;
  onProgress?: (progress: SSEProgress) => void;
  /** Receives each stage payload (RepoGraph, SignalRunDoc, SolutionSetDoc …) for hydration. */
  onStageComplete?: (stage: string, payload: unknown, cacheHit: boolean) => void;
  onComplete?: (data: SSECompleteData) => void;
  onError?: (error: SSEStreamError) => void;
}

export interface ParsedSSEFrame {
  event: string;
  data: unknown;
}

/**
 * Splits a text buffer into complete SSE frames (`event: <name>\ndata: <json>\n\n`).
 * Heartbeat comments (`: keep-alive`) and unparseable frames are dropped; the trailing
 * partial frame is returned in `rest` so frames split across chunks reassemble.
 */
export function parseSSEBuffer(buffer: string): { frames: ParsedSSEFrame[]; rest: string } {
  const normalized = buffer.replace(/\r\n?/g, '\n');
  const parts = normalized.split('\n\n');
  const rest = parts.pop() ?? '';
  const frames: ParsedSSEFrame[] = [];

  for (const part of parts) {
    let event = 'message';
    const data: string[] = [];
    for (const line of part.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (data.length === 0) continue;
    try {
      frames.push({ event, data: JSON.parse(data.join('\n')) });
    } catch {
      // Malformed JSON frame — ignore rather than abort the whole stream.
    }
  }
  return { frames, rest };
}

function errorMessageFrom(json: unknown): string | null {
  if (typeof json !== 'object' || json === null) return null;
  const record = json as { message?: unknown; error?: unknown };
  if (typeof record.message === 'string') return record.message;
  if (typeof record.error === 'string') return record.error;
  if (typeof record.error === 'object' && record.error !== null) {
    const nested = (record.error as { message?: unknown }).message;
    if (typeof nested === 'string') return nested;
  }
  return null;
}

function codeFrom(json: unknown, status: number): string {
  const code = typeof json === 'object' && json !== null ? (json as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && code) return code;
  if (typeof json === 'object' && json !== null) {
    const nested = (json as { error?: { code?: unknown } }).error;
    if (typeof nested === 'object' && nested !== null && typeof nested.code === 'string') return nested.code;
  }
  if (status === 401) return 'MISSING_LLM_KEY';
  if (status === 402) return 'VERTEX_PAYMENT_REQUIRED';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 429) return 'DEMO_RATE_LIMIT_EXCEEDED';
  return 'HTTP_ERROR';
}

/** Maps a non-2xx pre-flight JSON response (401 / 413 / 429 / 5xx …) to a stream error. */
async function preflightError(res: Response): Promise<SSEStreamError> {
  const json: unknown = await res.json().catch(() => null);
  return {
    code: codeFrom(json, res.status),
    message: errorMessageFrom(json) ?? `Request failed (HTTP ${res.status}).`,
    retryable: res.status >= 500,
    status: res.status,
  };
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/**
 * Streams a `POST` SSE endpoint (`/api/repos/index`, `/api/signals/run`,
 * `/api/clusters/[id]/solve`) with fetch + AbortController + ReadableStream.
 */
export function useSSEStream() {
  const { buildLLMHeaders } = useBYOKKeys();
  const headersRef = useRef(buildLLMHeaders);
  useEffect(() => {
    headersRef.current = buildLLMHeaders;
  }, [buildLLMHeaders]);

  const abortRef = useRef<AbortController | null>(null);
  const runIdRef = useRef(0);

  const [isStreaming, setIsStreaming] = useState(false);
  const [progress, setProgress] = useState<SSEProgress | null>(null);
  const [completedStages, setCompletedStages] = useState<CompletedStage[]>([]);
  const [error, setError] = useState<SSEStreamError | null>(null);
  const [summary, setSummary] = useState<Record<string, unknown> | null>(null);

  const resetStream = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
    setProgress(null);
    setCompletedStages([]);
    setError(null);
    setSummary(null);
  }, []);

  const cancelStream = useCallback(() => {
    runIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsStreaming(false);
  }, []);

  useEffect(
    () => () => {
      runIdRef.current += 1;
      abortRef.current?.abort();
    },
    [],
  );

  /** Resolves `true` only when the stream ends with a `complete` event. */
  const runStream = useCallback(
    async (url: string, body: unknown, options: RunStreamOptions = {}): Promise<boolean> => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      const runId = ++runIdRef.current;
      const live = () => runIdRef.current === runId;

      setIsStreaming(true);
      setProgress(null);
      setCompletedStages([]);
      setError(null);
      setSummary(null);

      const fail = (streamError: SSEStreamError) => {
        if (!live()) return;
        setError(streamError);
        setIsStreaming(false);
        options.onError?.(streamError);
      };

      let completed = false;
      try {
        const res = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            ...headersRef.current(),
            ...options.headers,
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });

        if (!res.ok) {
          fail(await preflightError(res));
          return false;
        }
        if (!res.body) {
          fail({ code: 'STREAM_UNAVAILABLE', message: 'The server returned no stream body.', retryable: true });
          return false;
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        const handle = (frame: ParsedSSEFrame): SSEStreamError | null => {
          const data = frame.data as Record<string, unknown>;
          if (frame.event === 'progress') {
            const next = data as unknown as SSEProgress;
            setProgress(next);
            options.onProgress?.(next);
          } else if (frame.event === 'stage_complete') {
            const stage = String(data.stage);
            const cacheHit = Boolean(data.cacheHit);
            setCompletedStages((prev) => [...prev.filter((s) => s.stage !== stage), { stage, cacheHit }]);
            options.onStageComplete?.(stage, data.payload, cacheHit);
          } else if (frame.event === 'error') {
            return {
              code: typeof data.code === 'string' ? data.code : 'STREAM_ERROR',
              message: typeof data.message === 'string' ? data.message : 'The stream reported an error.',
              retryable: Boolean(data.retryable),
            };
          } else if (frame.event === 'complete') {
            completed = true;
            const done = data as unknown as SSECompleteData;
            if (live()) setSummary(done.summary ?? {});
            options.onComplete?.(done);
          }
          return null;
        };

        for (;;) {
          const { done, value } = await reader.read();
          buffer += decoder.decode(value, { stream: !done });
          const parsed = parseSSEBuffer(done ? `${buffer}\n\n` : buffer);
          buffer = parsed.rest;
          let streamError: SSEStreamError | null = null;
          for (const frame of parsed.frames) {
            streamError = handle(frame);
            if (streamError) break;
          }
          if (streamError) {
            await reader.cancel().catch(() => undefined);
            fail(streamError);
            return false;
          }
          if (done) break;
        }

        if (!completed) {
          fail({
            code: 'STREAM_INTERRUPTED',
            message: 'The stream ended before completing. Retry to resume from cached stages.',
            retryable: true,
          });
          return false;
        }
        if (live()) setIsStreaming(false);
        return true;
      } catch (err) {
        if (isAbort(err) || !live()) return false;
        fail({
          code: 'NETWORK_ERROR',
          message: err instanceof Error ? err.message : 'Could not reach the SignalSpec API.',
          retryable: true,
        });
        return false;
      }
    },
    [],
  );

  return { isStreaming, progress, completedStages, error, summary, runStream, cancelStream, resetStream };
}

export type UseSSEStreamResult = ReturnType<typeof useSSEStream>;
