/**
 * SignalSpec — Minimal Stripe REST Client (test mode only, no Stripe SDK).
 *
 * All calls use plain `fetch` with form-encoded bodies against `STRIPE_API_BASE`.
 * Live keys (`sk_live_`, `rk_live_`) are refused before `fetch` is ever invoked.
 * Stripe response bodies are never echoed or logged.
 */

import { BILLING, STRIPE_API_BASE } from "@/lib/constants";
import type { CheckoutKind } from "@/types/signalspec";

const TEST_KEY_REGEX = /^sk_test_[A-Za-z0-9]+$/;
const TEST_SESSION_ID_REGEX = /^cs_test_[A-Za-z0-9]+$/;
const REQUEST_TIMEOUT_MS = 15_000;

export class StripeNotConfiguredError extends Error {
  readonly status = 503 as const;
  readonly code = "BILLING_NOT_CONFIGURED" as const;

  constructor(message = "Billing isn’t set up on this server.") {
    super(message);
    this.name = "StripeNotConfiguredError";
  }
}

export class StripeLiveKeyRefusedError extends Error {
  readonly status = 503 as const;
  readonly code = "STRIPE_LIVE_KEY_REFUSED" as const;

  constructor(message = "Live Stripe keys are refused. Use a test-mode key.") {
    super(message);
    this.name = "StripeLiveKeyRefusedError";
  }
}

export class StripeRequestError extends Error {
  readonly status = 502 as const;
  readonly code = "STRIPE_ERROR" as const;

  constructor(httpStatus: number) {
    super(`Stripe request failed (HTTP ${httpStatus}).`);
    this.name = "StripeRequestError";
  }
}

function resolveStripeKey(): string {
  const raw = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  if (!raw) {
    throw new StripeNotConfiguredError();
  }
  if (raw.startsWith("sk_live_") || raw.startsWith("rk_live_")) {
    throw new StripeLiveKeyRefusedError();
  }
  if (!TEST_KEY_REGEX.test(raw)) {
    throw new StripeNotConfiguredError();
  }
  return raw;
}

export function isStripeConfigured(): boolean {
  const raw = process.env.STRIPE_SECRET_KEY?.trim() ?? "";
  return TEST_KEY_REGEX.test(raw);
}

export function isValidCheckoutSessionId(id: unknown): id is string {
  return typeof id === "string" && TEST_SESSION_ID_REGEX.test(id);
}

async function stripeRequest<T>(
  method: "GET" | "POST",
  path: string,
  params?: Record<string, string>,
): Promise<T> {
  const key = resolveStripeKey();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${key}`,
  };
  let body: URLSearchParams | undefined;
  if (method === "POST") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(params ?? {});
  }

  const res = await fetch(`${STRIPE_API_BASE}${path}`, {
    method,
    headers,
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  if (!res.ok) {
    throw new StripeRequestError(res.status);
  }

  return (await res.json()) as T;
}

export interface CreateCheckoutSessionParams {
  kind: CheckoutKind;
  githubUserId: string;
  customerId?: string | null;
  successUrl: string;
  cancelUrl: string;
}

export async function createCheckoutSession(
  params: CreateCheckoutSessionParams,
): Promise<{ id: string; url: string }> {
  const isPro = params.kind === "pro";
  const form: Record<string, string> = {
    mode: isPro ? "subscription" : "payment",
    "line_items[0][price_data][currency]": BILLING.CURRENCY,
    "line_items[0][price_data][unit_amount]": String(
      isPro ? BILLING.PRO_PRICE_CENTS : BILLING.TOPUP_PRICE_CENTS,
    ),
    "line_items[0][price_data][product_data][name]": isPro
      ? "SignalSpec Pro"
      : "SignalSpec · 50 specs",
    "line_items[0][quantity]": "1",
    client_reference_id: params.githubUserId,
    "metadata[githubUserId]": params.githubUserId,
    "metadata[kind]": params.kind,
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
  };

  if (isPro) {
    form["line_items[0][price_data][recurring][interval]"] = "month";
  }
  if (params.customerId) {
    form.customer = params.customerId;
  }

  const data = await stripeRequest<{ id?: unknown; url?: unknown }>(
    "POST",
    "/checkout/sessions",
    form,
  );
  if (typeof data.id !== "string" || typeof data.url !== "string" || !data.id || !data.url) {
    throw new StripeRequestError(502);
  }
  return { id: data.id, url: data.url };
}

export interface StripeCheckoutSession {
  id: string;
  status: string | null;
  payment_status: string | null;
  mode: string | null;
  client_reference_id: string | null;
  metadata: { kind?: string } | null;
  customer: string | null;
  subscription: string | null;
  livemode: boolean;
}

export async function retrieveCheckoutSession(
  id: string,
): Promise<StripeCheckoutSession> {
  const raw = await stripeRequest<Record<string, unknown>>(
    "GET",
    `/checkout/sessions/${encodeURIComponent(id)}`,
  );
  const metadata =
    raw.metadata && typeof raw.metadata === "object"
      ? (raw.metadata as { kind?: string })
      : null;
  return {
    id: typeof raw.id === "string" ? raw.id : id,
    status: typeof raw.status === "string" ? raw.status : null,
    payment_status:
      typeof raw.payment_status === "string" ? raw.payment_status : null,
    mode: typeof raw.mode === "string" ? raw.mode : null,
    client_reference_id:
      typeof raw.client_reference_id === "string"
        ? raw.client_reference_id
        : null,
    metadata,
    customer: typeof raw.customer === "string" ? raw.customer : null,
    subscription: typeof raw.subscription === "string" ? raw.subscription : null,
    livemode: raw.livemode === true,
  };
}

export async function getSubscriptionStatus(id: string): Promise<string> {
  const raw = await stripeRequest<{ status?: unknown }>(
    "GET",
    `/subscriptions/${encodeURIComponent(id)}`,
  );
  if (typeof raw.status !== "string" || !raw.status) {
    throw new StripeRequestError(502);
  }
  return raw.status;
}

export async function createPortalSession(
  customerId: string,
  returnUrl: string,
): Promise<{ url: string }> {
  const raw = await stripeRequest<{ url?: unknown }>(
    "POST",
    "/billing_portal/sessions",
    {
      customer: customerId,
      return_url: returnUrl,
    },
  );
  if (typeof raw.url !== "string" || !raw.url) {
    throw new StripeRequestError(502);
  }
  return { url: raw.url };
}
