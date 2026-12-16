/**
 * SignalSpec — Server-Sent Events (SSE) Streaming Utility
 *
 * Implements Cloud Run / HTTP/2-safe SSE framing:
 *  - Standard `SSE_RESPONSE_HEADERS` (`Content-Type: text/event-stream`,
 *    `Cache-Control: no-cache, no-transform`, `Connection: keep-alive`,
 *    `X-Accel-Buffering: no`)
 *  - Preserves merged `Set-Cookie` headers (e.g. GitHub OAuth 401 refresh)
 *  - Periodic `: keep-alive\n\n` heartbeat every 15s (`SSE_KEEPALIVE_INTERVAL_MS`)
 *  - Secret-redacted error framing (`event: error`) on unhandled handler throws
 *  - Guaranteed timer cleanup on stream completion, error, or client abort
 */

import {
  SSE_KEEPALIVE_INTERVAL_MS,
  SSE_RESPONSE_HEADERS,
} from "@/lib/constants";
import { redactSecrets } from "@/lib/security/crypto";
import type { SSEEvent } from "@/types/signalspec";

const encoder = new TextEncoder();

export function formatSSEEvent(event: SSEEvent): string {
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

export interface CreateSSEResponseOptions {
  /** Optional heartbeat interval override (defaults to `SSE_KEEPALIVE_INTERVAL_MS` = 15s). */
  keepAliveMs?: number;
  /** Optional upstream request `AbortSignal` to cancel handler work on disconnect. */
  requestSignal?: AbortSignal;
}

function mergeResponseHeaders(extraHeaders?: Headers): Headers {
  const headers = new Headers();

  if (extraHeaders) {
    // Preserve multiple Set-Cookie headers cleanly when supported by the runtime.
    const setCookies =
      typeof extraHeaders.getSetCookie === "function"
        ? extraHeaders.getSetCookie()
        : [];

    for (const cookie of setCookies) {
      headers.append("set-cookie", cookie);
    }

    extraHeaders.forEach((value, key) => {
      if (key.toLowerCase() === "set-cookie") {
        if (setCookies.length === 0) {
          headers.append("set-cookie", value);
        }
        return;
      }
      headers.set(key, value);
    });
  }

  for (const [key, value] of Object.entries(SSE_RESPONSE_HEADERS)) {
    headers.set(key, value);
  }

  return headers;
}

function normalizeSSEError(err: unknown): {
  code: string;
  message: string;
  retryable: boolean;
} {
  const anyErr = err as {
    code?: string;
    message?: string;
    retryable?: boolean;
    status?: number;
  };

  const code =
    typeof anyErr?.code === "string" && anyErr.code.trim().length > 0
      ? anyErr.code
      : "STREAM_PIPELINE_ERROR";

  const rawMessage =
    err instanceof Error
      ? err.message
      : typeof anyErr?.message === "string"
        ? anyErr.message
        : "An unexpected pipeline error occurred.";

  const retryable =
    typeof anyErr?.retryable === "boolean"
      ? anyErr.retryable
      : !(
          anyErr?.status === 400 ||
          anyErr?.status === 401 ||
          anyErr?.status === 403 ||
          anyErr?.status === 404 ||
          anyErr?.status === 413
        );

  return {
    code,
    message: redactSecrets(rawMessage),
    retryable,
  };
}

/**
 * Creates a streaming `Response` emitting typed `SSEEvent`s with automatic
 * keep-alive heartbeats, abort propagation, and secret-redacted error framing.
 */
export function createSSEResponse(
  handler: (
    emit: (event: SSEEvent) => void,
    signal: AbortSignal,
  ) => Promise<void>,
  extraHeaders?: Headers,
  options?: CreateSSEResponseOptions,
): Response {
  const headers = mergeResponseHeaders(extraHeaders);
  const keepAliveMs = options?.keepAliveMs ?? SSE_KEEPALIVE_INTERVAL_MS;

  const abortController = new AbortController();
  let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const cleanup = () => {
    closed = true;
    if (keepAliveTimer !== null) {
      clearInterval(keepAliveTimer);
      keepAliveTimer = null;
    }
    if (options?.requestSignal) {
      options.requestSignal.removeEventListener("abort", onExternalAbort);
    }
  };

  const onExternalAbort = () => {
    if (!abortController.signal.aborted) {
      abortController.abort();
    }
    cleanup();
  };

  if (options?.requestSignal) {
    if (options.requestSignal.aborted) {
      abortController.abort();
    } else {
      options.requestSignal.addEventListener("abort", onExternalAbort, {
        once: true,
      });
    }
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const safeEnqueue = (chunk: string) => {
        if (closed || abortController.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const emit = (event: SSEEvent) => {
        safeEnqueue(formatSSEEvent(event));
      };

      if (keepAliveMs > 0) {
        keepAliveTimer = setInterval(() => {
          safeEnqueue(": keep-alive\n\n");
        }, keepAliveMs);
        // Prevent keep-alive timer from holding the Node event loop open if unref exists
        if (typeof keepAliveTimer === "object" && "unref" in keepAliveTimer) {
          keepAliveTimer.unref();
        }
      }

      void (async () => {
        try {
          await handler(emit, abortController.signal);
        } catch (err) {
          if (!closed && !abortController.signal.aborted) {
            emit({
              event: "error",
              data: normalizeSSEError(err),
            });
          }
        } finally {
          cleanup();
          try {
            controller.close();
          } catch {
            // Stream may already be closed/cancelled by client
          }
        }
      })();
    },
    cancel() {
      if (!abortController.signal.aborted) {
        abortController.abort();
      }
      cleanup();
    },
  });

  return new Response(stream, {
    status: 200,
    headers,
  });
}
