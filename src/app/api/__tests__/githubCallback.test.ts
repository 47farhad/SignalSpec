import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callbackGet } from "@/app/api/auth/github/callback/route";
import { DEFAULT_POST_AUTH_PATH, SESSION_COOKIES } from "@/lib/constants";
import { encryptPayload } from "@/lib/security/crypto";
import type { GitHubSessionPayload } from "@/types/signalspec";

const originalEnv = { ...process.env };

function makeGitHubCookie(): string {
  const payload: GitHubSessionPayload = {
    githubUserId: "140386718",
    githubLogin: "47farhad",
    accessToken: "ghu_test_token_1234567890",
    issuedAt: Date.now(),
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

beforeEach(() => {
  process.env = { ...originalEnv };
  process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
  process.env.NEXT_PUBLIC_APP_URL = "https://signalspec.example";
  process.env.GITHUB_CLIENT_ID = "iv_test_client";
  process.env.GITHUB_CLIENT_SECRET = "secret_test_value";
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  process.env = { ...originalEnv };
  vi.unstubAllGlobals();
});

describe("GET /api/auth/github/callback", () => {
  it("redirects signed-in users to /projects without exchanging code on GitHub App install callback", async () => {
    const req = new NextRequest(
      "https://signalspec.example/api/auth/github/callback?code=untrusted_code&installation_id=99&setup_action=install",
      { headers: { cookie: makeGitHubCookie() } },
    );

    const res = await callbackGet(req);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `https://signalspec.example${DEFAULT_POST_AUTH_PATH}`,
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("redirects signed-out users to /api/auth/github/login without exchanging code on GitHub App install callback", async () => {
    const req = new NextRequest(
      "https://signalspec.example/api/auth/github/callback?code=untrusted_code&installation_id=99&setup_action=update",
    );

    const res = await callbackGet(req);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "https://signalspec.example/api/auth/github/login",
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still rejects missing state when installation_id and setup_action are absent", async () => {
    const req = new NextRequest(
      "https://signalspec.example/api/auth/github/callback?code=untrusted_code",
    );

    const res = await callbackGet(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("INVALID_OAUTH_STATE");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("still rejects mismatched state even if installation_id is present", async () => {
    const stateCookie = `${SESSION_COOKIES.GITHUB_OAUTH_STATE_COOKIE}=${encryptPayload({
      state: "expected_state",
      returnTo: "/projects",
      issuedAt: Date.now(),
    })}`;
    const req = new NextRequest(
      "https://signalspec.example/api/auth/github/callback?code=untrusted_code&state=wrong_state&installation_id=99&setup_action=install",
      { headers: { cookie: stateCookie } },
    );

    const res = await callbackGet(req);
    expect(res.status).toBe(400);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe("INVALID_OAUTH_STATE");
    expect(fetch).not.toHaveBeenCalled();
  });
});
