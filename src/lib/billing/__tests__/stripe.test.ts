import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCheckoutSession,
  createPortalSession,
  getSubscriptionStatus,
  isStripeConfigured,
  isValidCheckoutSessionId,
  retrieveCheckoutSession,
  StripeLiveKeyRefusedError,
  StripeNotConfiguredError,
  StripeRequestError,
} from "@/lib/billing/stripe";
import { BILLING, STRIPE_API_BASE } from "@/lib/constants";

const originalEnv = { ...process.env };

beforeEach(() => {
  process.env = { ...originalEnv };
  process.env.STRIPE_SECRET_KEY = "sk_test_validkey123";
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...originalEnv };
});

describe("stripe client", () => {
  it("validates test keys and session IDs strictly", () => {
    expect(isStripeConfigured()).toBe(true);
    process.env.STRIPE_SECRET_KEY = "sk_live_abc";
    expect(isStripeConfigured()).toBe(false);
    process.env.STRIPE_SECRET_KEY = "rk_live_abc";
    expect(isStripeConfigured()).toBe(false);
    process.env.STRIPE_SECRET_KEY = "invalid";
    expect(isStripeConfigured()).toBe(false);
    delete process.env.STRIPE_SECRET_KEY;
    expect(isStripeConfigured()).toBe(false);

    expect(isValidCheckoutSessionId("cs_test_abc123")).toBe(true);
    expect(isValidCheckoutSessionId("cs_live_abc123")).toBe(false);
    expect(isValidCheckoutSessionId("cs_test_bad/path")).toBe(false);
    expect(isValidCheckoutSessionId(undefined)).toBe(false);
  });

  it("refuses unset and live keys before calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    delete process.env.STRIPE_SECRET_KEY;
    await expect(
      createCheckoutSession({
        kind: "pro",
        githubUserId: "123",
        successUrl: "https://app.test/ok",
        cancelUrl: "https://app.test/cancel",
      }),
    ).rejects.toBeInstanceOf(StripeNotConfiguredError);

    process.env.STRIPE_SECRET_KEY = "sk_live_nope";
    await expect(getSubscriptionStatus("sub_1")).rejects.toBeInstanceOf(StripeLiveKeyRefusedError);

    process.env.STRIPE_SECRET_KEY = "rk_live_nope";
    await expect(createPortalSession("cus_1", "https://app.test/settings")).rejects.toBeInstanceOf(
      StripeLiveKeyRefusedError,
    );

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("sends form-encoded params for pro and topup without Stripe-Version header", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({ id: "cs_test_1", url: "https://checkout.stripe.com/session" }),
        { status: 200 },
      ),
    );

    await createCheckoutSession({
      kind: "pro",
      githubUserId: "42",
      successUrl: "https://app.test/billing/return?session_id={CHECKOUT_SESSION_ID}",
      cancelUrl: "https://app.test/projects",
    });

    const [proUrl, proInit] = fetchSpy.mock.calls[0]!;
    expect(proUrl).toBe(`${STRIPE_API_BASE}/checkout/sessions`);
    expect(proInit?.headers).toEqual({
      Authorization: "Bearer sk_test_validkey123",
      "Content-Type": "application/x-www-form-urlencoded",
    });
    const proBody = new URLSearchParams(String(proInit?.body));
    expect(proBody.get("mode")).toBe("subscription");
    expect(proBody.get("line_items[0][price_data][unit_amount]")).toBe(
      String(BILLING.PRO_PRICE_CENTS),
    );
    expect(proBody.get("line_items[0][price_data][recurring][interval]")).toBe("month");
    expect(proBody.get("metadata[kind]")).toBe("pro");
    expect(String(proInit?.body)).toContain("%7BCHECKOUT_SESSION_ID%7D");

    await createCheckoutSession({
      kind: "topup",
      githubUserId: "42",
      customerId: "cus_test_42",
      successUrl: "https://app.test/return",
      cancelUrl: "https://app.test/settings",
    });
    const topupBody = new URLSearchParams(String(fetchSpy.mock.calls[1]?.[1]?.body));
    expect(topupBody.get("mode")).toBe("payment");
    expect(topupBody.get("customer")).toBe("cus_test_42");
    expect(topupBody.get("line_items[0][price_data][unit_amount]")).toBe(
      String(BILLING.TOPUP_PRICE_CENTS),
    );
    expect(topupBody.get("line_items[0][price_data][recurring][interval]")).toBeNull();
  });

  it("throws generic StripeRequestError without echoing Stripe response body", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response("sensitive stripe error text sk_test_leak", { status: 400 }),
    );
    await expect(retrieveCheckoutSession("cs_test_bad")).rejects.toSatisfy((err: unknown) => {
      expect(err).toBeInstanceOf(StripeRequestError);
      const e = err as StripeRequestError;
      expect(e.message).toBe("Stripe request failed (HTTP 400).");
      expect(e.message).not.toContain("sensitive");
      return true;
    });
  });
});
