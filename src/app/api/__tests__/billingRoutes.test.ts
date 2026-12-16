import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as entitlementGet } from "@/app/api/billing/entitlement/route";
import { POST as checkoutPost } from "@/app/api/billing/mock-checkout/route";
import { POST as indexRepoPost } from "@/app/api/repos/index/route";
import { LLM_HEADERS, SESSION_COOKIES } from "@/lib/constants";

const CARD_DIGITS = "4242004242424242";

function checkoutRequest(body: unknown): NextRequest {
  return new NextRequest("http://127.0.0.1:3000/api/billing/mock-checkout", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const GOOD_CARD = { cardNumber: "4242 0042 4242 4242", expiry: "12/99", cvc: "123" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("POST /api/billing/mock-checkout", () => {
  it("issues an encrypted HttpOnly entitlement cookie without any card data", async () => {
    const res = await checkoutPost(checkoutRequest(GOOD_CARD));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body.vertexEntitled).toBe(true);
    expect(typeof body.expiresAt).toBe("number");

    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE}=v1.`);
    expect(setCookie).toMatch(/httponly/i);
    expect(setCookie).toMatch(/samesite=lax/i);
    expect(setCookie).not.toMatch(/;\s*secure/i);

    const serialized = `${setCookie}${JSON.stringify(body)}`;
    expect(serialized).not.toContain(CARD_DIGITS);
    expect(serialized).not.toContain("4242 0042");
    expect(serialized).not.toContain("12/99");
  });

  it("marks the cookie Secure in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SESSION_ENCRYPTION_KEY", "a".repeat(64));
    const res = await checkoutPost(checkoutRequest(GOOD_CARD));
    expect(res.status).toBe(200);
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toMatch(/;\s*secure/i);
    expect(setCookie).toMatch(/httponly/i);
    expect(setCookie).toMatch(/samesite=lax/i);
  });

  it("declines a wrong card with 402 and sets no cookie", async () => {
    const res = await checkoutPost(
      checkoutRequest({ cardNumber: "4242 4242 4242 4242", expiry: "12/99", cvc: "123" }),
    );
    expect(res.status).toBe(402);
    expect((await res.json()).code).toBe("CARD_DECLINED");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("rejects malformed details and bad bodies with 400 and no cookie", async () => {
    const malformed = await checkoutPost(
      checkoutRequest({ cardNumber: "1234", expiry: "12/99", cvc: "123" }),
    );
    expect(malformed.status).toBe(400);
    expect((await malformed.json()).code).toBe("INVALID_PAYMENT_DETAILS");
    expect(malformed.headers.get("set-cookie")).toBeNull();

    for (const body of ["not json", "[]", "null"]) {
      const res = await checkoutPost(checkoutRequest(body));
      expect(res.status).toBe(400);
      expect(res.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("GET /api/billing/entitlement", () => {
  beforeEach(() => vi.unstubAllEnvs());

  it("reports unpaid without a cookie and entitled with the issued cookie", async () => {
    const unpaid = await entitlementGet(
      new NextRequest("http://127.0.0.1:3000/api/billing/entitlement"),
    );
    expect(await unpaid.json()).toEqual({ vertexEntitled: false });

    const paid = await checkoutPost(checkoutRequest(GOOD_CARD));
    const cookieValue = /signalspec_vertex_entitlement=([^;]+)/.exec(
      paid.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(cookieValue).toBeTruthy();

    const res = await entitlementGet(
      new NextRequest("http://127.0.0.1:3000/api/billing/entitlement", {
        headers: { cookie: `${SESSION_COOKIES.VERTEX_ENTITLEMENT_COOKIE}=${cookieValue}` },
      }),
    );
    const json = await res.json();
    expect(json.vertexEntitled).toBe(true);
    expect(typeof json.expiresAt).toBe("number");
  });
});

describe("LLM routes gate Vertex AI server-side", () => {
  it("POST /api/repos/index returns 402 VERTEX_PAYMENT_REQUIRED for unpaid vertex", async () => {
    const res = await indexRepoPost(
      new NextRequest("http://127.0.0.1:3000/api/repos/index", {
        method: "POST",
        headers: { "content-type": "application/json", [LLM_HEADERS.PROVIDER]: "vertex" },
        body: JSON.stringify({ repoSource: "public", repoFullName: "acme/app" }),
      }),
    );
    expect(res.status).toBe(402);
    expect((await res.json()).code).toBe("VERTEX_PAYMENT_REQUIRED");
  });
});
