import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as checkoutPost } from "@/app/api/billing/checkout/route";
import { POST as confirmPost } from "@/app/api/billing/confirm/route";
import { POST as portalPost } from "@/app/api/billing/portal/route";
import { GET as statusGet } from "@/app/api/billing/status/route";
import { BILLING, SESSION_COOKIES, STRIPE_API_BASE } from "@/lib/constants";
import { addOneMonth, saveBillingAccount } from "@/lib/db/billing";
import {
  createProject,
  resetMemoryDbForTests,
  updateWorkspaceBackground,
} from "@/lib/db/firestore";
import {
  createAnonSessionPayload,
  encryptPayload,
} from "@/lib/security/crypto";
import type { AnonSessionPayload, GitHubSessionPayload } from "@/types/signalspec";

const USER = "424242";
const OTHER_USER = "999999";
const TEST_KEY = "sk_test_1234567890abcdef";

const originalEnv = { ...process.env };

function makeGitHubCookie(githubUserId = USER): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin: "founder",
    accessToken: "ghu_test_token_1234567890",
    issuedAt: Date.now(),
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

function makeAnonCookie(session: AnonSessionPayload): string {
  return `${SESSION_COOKIES.ANON_SESSION_COOKIE}=${encryptPayload(session)}`;
}

function jsonRequest(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(`http://127.0.0.1:3000${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  process.env = { ...originalEnv };
  delete process.env.GOOGLE_CLOUD_PROJECT;
  delete process.env.K_SERVICE;
  process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  process.env.NEXT_PUBLIC_APP_URL = "https://signalspec.example";
  process.env.STRIPE_SECRET_KEY = TEST_KEY;
  resetMemoryDbForTests();
  vi.restoreAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...originalEnv };
});

describe("GET /api/billing/status", () => {
  it("returns anon status without cookies", async () => {
    const res = await statusGet(new NextRequest("http://127.0.0.1:3000/api/billing/status"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      plan: "anon",
      signedIn: false,
      credits: { allowance: 1, used: 0, topUp: 0, remaining: 1 },
      periodEndsAt: null,
      stripeConfigured: true,
      hasBillingAccount: false,
    });
  });

  it("returns anon usage, free, and pro status accurately", async () => {
    const anon = createAnonSessionPayload();
    const anonRes = await statusGet(
      new NextRequest("http://127.0.0.1:3000/api/billing/status", {
        headers: { cookie: makeAnonCookie(anon) },
      }),
    );
    expect(await anonRes.json()).toMatchObject({
      plan: "anon",
      signedIn: false,
      credits: { allowance: 1, used: 0, remaining: 1 },
    });

    const freeRes = await statusGet(
      new NextRequest("http://127.0.0.1:3000/api/billing/status", {
        headers: { cookie: makeGitHubCookie(USER) },
      }),
    );
    expect(await freeRes.json()).toMatchObject({
      plan: "free",
      signedIn: true,
      credits: { allowance: 3, used: 0, topUp: 0, remaining: 3 },
      hasBillingAccount: false,
    });

    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 14,
      periodEndsAt: addOneMonth(Date.now()),
      topUpCredits: 50,
      stripeCustomerId: "cus_test_123",
      stripeSubscriptionId: "sub_test_123",
      updatedAt: new Date().toISOString(),
    });
    const proRes = await statusGet(
      new NextRequest("http://127.0.0.1:3000/api/billing/status", {
        headers: { cookie: makeGitHubCookie(USER) },
      }),
    );
    expect(await proRes.json()).toMatchObject({
      plan: "pro",
      signedIn: true,
      credits: { allowance: 100, used: 14, topUp: 50, remaining: 136 },
      hasBillingAccount: true,
    });
  });
});

describe("POST /api/billing/checkout", () => {
  it("returns 401 when signed out", async () => {
    const res = await checkoutPost(jsonRequest("/api/billing/checkout", { kind: "pro" }));
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("GITHUB_AUTH_REQUIRED");
  });

  it("returns 402 PRO_REQUIRED for topup on Free plan", async () => {
    const res = await checkoutPost(
      jsonRequest("/api/billing/checkout", { kind: "topup" }, { cookie: makeGitHubCookie() }),
    );
    expect(res.status).toBe(402);
    expect(await res.json()).toMatchObject({ code: "PRO_REQUIRED", feature: "topup" });
  });

  it("returns 409 ALREADY_PRO when Pro user requests pro checkout", async () => {
    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 0,
      periodEndsAt: addOneMonth(Date.now()),
      topUpCredits: 0,
      stripeCustomerId: "cus_test_1",
      stripeSubscriptionId: "sub_test_1",
      updatedAt: new Date().toISOString(),
    });
    const res = await checkoutPost(
      jsonRequest("/api/billing/checkout", { kind: "pro" }, { cookie: makeGitHubCookie() }),
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("ALREADY_PRO");
  });

  it("returns 503 when Stripe is unset or configured with a live key without calling fetch", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    delete process.env.STRIPE_SECRET_KEY;
    const unsetRes = await checkoutPost(
      jsonRequest("/api/billing/checkout", { kind: "pro" }, { cookie: makeGitHubCookie() }),
    );
    expect(unsetRes.status).toBe(503);
    expect((await unsetRes.json()).code).toBe("BILLING_NOT_CONFIGURED");
    expect(fetchSpy).not.toHaveBeenCalled();

    process.env.STRIPE_SECRET_KEY = "sk_live_forbiddenkey";
    const liveRes = await checkoutPost(
      jsonRequest("/api/billing/checkout", { kind: "pro" }, { cookie: makeGitHubCookie() }),
    );
    expect(liveRes.status).toBe(503);
    expect((await liveRes.json()).code).toBe("STRIPE_LIVE_KEY_REFUSED");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("posts exact form-encoded subscription params including encoded {CHECKOUT_SESSION_ID}", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({ id: "cs_test_abc123", url: "https://checkout.stripe.com/c/pay/cs_test_abc123" }),
        { status: 200 },
      ),
    );

    const res = await checkoutPost(
      jsonRequest(
        "/api/billing/checkout",
        { kind: "pro", resume: "/projects/ws_1?resume=watch" },
        { cookie: makeGitHubCookie() },
      ),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      url: "https://checkout.stripe.com/c/pay/cs_test_abc123",
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [url, init] = fetchSpy.mock.calls[0]!;
    expect(url).toBe(`${STRIPE_API_BASE}/checkout/sessions`);
    expect(init?.method).toBe("POST");
    const rawBody = init?.body?.toString() ?? "";
    expect(rawBody).toContain("mode=subscription");
    expect(rawBody).toContain(`unit_amount%5D=${BILLING.PRO_PRICE_CENTS}`);
    expect(rawBody).toContain("recurring%5D%5Binterval%5D=month");
    expect(rawBody).toContain(`client_reference_id=${USER}`);
    expect(rawBody).toContain("%7BCHECKOUT_SESSION_ID%7D");
  });
});

describe("POST /api/billing/confirm", () => {
  it("handles happy path, idempotency, and resumes plan_required projects on Pro fulfilment", async () => {
    const project = await createProject({ githubUserId: USER, name: "Tracked" });
    await updateWorkspaceBackground(project.id, {
      skipReason: "plan_required",
      nextEligibleAt: new Date(Date.now() + 60_000).toISOString(),
    });

    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      new Response(
        JSON.stringify({
          id: "cs_test_paid123",
          status: "complete",
          payment_status: "paid",
          mode: "subscription",
          client_reference_id: USER,
          metadata: { kind: "pro" },
          customer: "cus_test_paid",
          subscription: "sub_test_paid",
          livemode: false,
        }),
        { status: 200 },
      ),
    );

    const first = await confirmPost(
      jsonRequest(
        "/api/billing/confirm",
        { sessionId: "cs_test_paid123" },
        { cookie: makeGitHubCookie(USER) },
      ),
    );
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({
      fulfilled: "pro",
      status: { plan: "pro", credits: { allowance: 100, used: 0, remaining: 100 } },
    });

    const second = await confirmPost(
      jsonRequest(
        "/api/billing/confirm",
        { sessionId: "cs_test_paid123" },
        { cookie: makeGitHubCookie(USER) },
      ),
    );
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      fulfilled: "pro",
      status: { plan: "pro", credits: { allowance: 100, used: 0, remaining: 100 } },
    });
  });

  it("rejects livemode, wrong user, and incomplete sessions", async () => {
    const cases: Array<{
      name: string;
      payload: Record<string, unknown>;
      status: number;
      code: string;
    }> = [
      {
        name: "livemode",
        payload: {
          id: "cs_test_live1",
          status: "complete",
          payment_status: "paid",
          client_reference_id: USER,
          metadata: { kind: "pro" },
          livemode: true,
        },
        status: 400,
        code: "STRIPE_LIVE_MODE_REFUSED",
      },
      {
        name: "forbidden",
        payload: {
          id: "cs_test_other1",
          status: "complete",
          payment_status: "paid",
          client_reference_id: OTHER_USER,
          metadata: { kind: "pro" },
          livemode: false,
        },
        status: 403,
        code: "CHECKOUT_FORBIDDEN",
      },
      {
        name: "incomplete",
        payload: {
          id: "cs_test_open1",
          status: "open",
          payment_status: "unpaid",
          client_reference_id: USER,
          metadata: { kind: "pro" },
          livemode: false,
        },
        status: 409,
        code: "CHECKOUT_INCOMPLETE",
      },
    ];

    for (const c of cases) {
      vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(JSON.stringify(c.payload), { status: 200 }),
      );
      const res = await confirmPost(
        jsonRequest(
          "/api/billing/confirm",
          { sessionId: c.payload.id },
          { cookie: makeGitHubCookie(USER) },
        ),
      );
      expect(res.status, c.name).toBe(c.status);
      expect((await res.json()).code, c.name).toBe(c.code);
    }
  });
});

describe("POST /api/billing/portal", () => {
  it("returns 404 when no billing account exists and 503 when Stripe refuses portal creation", async () => {
    const missingRes = await portalPost(
      jsonRequest("/api/billing/portal", {}, { cookie: makeGitHubCookie(USER) }),
    );
    expect(missingRes.status).toBe(404);
    expect((await missingRes.json()).code).toBe("NO_BILLING_ACCOUNT");

    await saveBillingAccount(USER, {
      plan: "pro",
      periodCreditsUsed: 0,
      periodEndsAt: addOneMonth(Date.now()),
      topUpCredits: 0,
      stripeCustomerId: "cus_test_portal",
      stripeSubscriptionId: "sub_test_portal",
      updatedAt: new Date().toISOString(),
    });

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(JSON.stringify({ error: { message: "secret internal detail" } }), { status: 400 }),
    );
    const unavailableRes = await portalPost(
      jsonRequest("/api/billing/portal", {}, { cookie: makeGitHubCookie(USER) }),
    );
    expect(unavailableRes.status).toBe(503);
    const json = await unavailableRes.json();
    expect(json.code).toBe("PORTAL_UNAVAILABLE");
    expect(JSON.stringify(json)).not.toContain("secret internal detail");
  });
});
