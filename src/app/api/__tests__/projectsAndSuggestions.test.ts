const { mockIsProActive } = vi.hoisted(() => ({
  mockIsProActive: vi.fn(async () => true),
}));

vi.mock("@/lib/billing/plan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/billing/plan")>();
  return { ...actual, isProActive: mockIsProActive };
});

import crypto from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as githubCallbackGet } from "@/app/api/auth/github/callback/route";
import { GET as githubLoginGet } from "@/app/api/auth/github/login/route";
import { GET as projectsGet, POST as projectsPost } from "@/app/api/projects/route";
import {
  DELETE as projectDelete,
  GET as projectGet,
  PATCH as projectPatch,
} from "@/app/api/projects/[id]/route";
import {
  DELETE as projectRepoDelete,
  POST as projectRepoPost,
} from "@/app/api/projects/[id]/repos/route";
import { GET as privateListGet } from "@/app/api/repos/private-list/route";
import { GET as suggestionsGet } from "@/app/api/repos/suggestions/route";
import { GET as workspaceGet } from "@/app/api/workspaces/[id]/route";
import {
  DEFAULT_POST_AUTH_PATH,
  DEMO_WORKSPACE_ID,
  SESSION_COOKIES,
} from "@/lib/constants";
import { createWorkspace, resetMemoryDbForTests } from "@/lib/db/firestore";
import { decryptPayload, encryptPayload } from "@/lib/security/crypto";
import type {
  GitHubSessionPayload,
  HydratedWorkspacePayload,
  ListProjectsResponse,
  ProjectResponse,
  RepoSuggestionsResponse,
} from "@/types/signalspec";

function makeSessionCookie(
  githubUserId: string,
  githubLogin: string,
  overrides: Partial<GitHubSessionPayload> = {},
): string {
  const payload: GitHubSessionPayload = {
    githubUserId,
    githubLogin,
    accessToken: `ghu_token_${githubUserId}_1234567890`,
    refreshToken: `ghr_refresh_${githubUserId}_1234567890`,
    issuedAt: Date.now(),
    ...overrides,
  };
  return `${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=${encryptPayload(payload)}`;
}

function makeReq(
  url: string,
  options: { method?: string; cookie?: string; body?: unknown } = {},
): NextRequest {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return new NextRequest(url, {
    method: options.method ?? "GET",
    headers,
    body:
      options.body === undefined
        ? undefined
        : typeof options.body === "string"
          ? options.body
          : JSON.stringify(options.body),
  });
}

describe("API routes — /api/projects, /api/repos/suggestions & OAuth redirect", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_CLOUD_PROJECT;
    delete process.env.K_SERVICE;
    process.env.SESSION_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    process.env.NEXT_PUBLIC_APP_URL = "http://localhost:3000";
    resetMemoryDbForTests();
    mockIsProActive.mockReset().mockResolvedValue(true);
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  it("returns 401 for all project and suggestion routes when unauthenticated", async () => {
    const idCtx = { params: Promise.resolve({ id: "prj_123" }) };
    expect((await projectsGet(makeReq("http://localhost:3000/api/projects"))).status).toBe(401);
    expect(
      (
        await projectsPost(
          makeReq("http://localhost:3000/api/projects", {
            method: "POST",
            body: { name: "Test" },
          }),
        )
      ).status,
    ).toBe(401);
    expect(
      (await projectGet(makeReq("http://localhost:3000/api/projects/prj_123"), idCtx)).status,
    ).toBe(401);
    expect(
      (
        await projectPatch(
          makeReq("http://localhost:3000/api/projects/prj_123", {
            method: "PATCH",
            body: { name: "Renamed" },
          }),
          idCtx,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await projectDelete(
          makeReq("http://localhost:3000/api/projects/prj_123", { method: "DELETE" }),
          idCtx,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await projectRepoPost(
          makeReq("http://localhost:3000/api/projects/prj_123/repos", {
            method: "POST",
            body: { repoSource: "oauth", repoFullName: "acme/api" },
          }),
          idCtx,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await projectRepoDelete(
          makeReq("http://localhost:3000/api/projects/prj_123/repos", {
            method: "DELETE",
            body: { repoFullName: "acme/api" },
          }),
          idCtx,
        )
      ).status,
    ).toBe(401);
    expect(
      (
        await suggestionsGet(
          makeReq("http://localhost:3000/api/repos/suggestions?name=billing"),
        )
      ).status,
    ).toBe(401);
  });

  it("supports full CRUD, repo attach/detach, SSRF rejection, ownership 403/404, and GET /api/workspaces/[id]", async () => {
    const alice = makeSessionCookie("101", "alice");
    const bob = makeSessionCookie("202", "bob");

    // SSRF rejection on create
    const ssrfRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: alice,
        body: {
          name: "Bad",
          repos: [
            { repoSource: "public", repoUrl: "http://169.254.169.254/latest/meta-data" },
          ],
        },
      }),
    );
    expect(ssrfRes.status).toBe(400);

    // Create project with 1 oauth repo
    const createRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: alice,
        body: {
          name: "Billing",
          repos: [{ repoSource: "oauth", repoFullName: "acme/billing-api" }],
        },
      }),
    );
    expect(createRes.status).toBe(201);
    const { project } = (await createRes.json()) as ProjectResponse;
    expect(project.name).toBe("Billing");
    expect(project.repos).toHaveLength(1);
    expect(project.repoFullName).toBe("acme/billing-api");

    const idCtx = { params: Promise.resolve({ id: project.id }) };

    // Bob cannot view, rename, attach, or delete Alice's project
    expect(
      (await projectGet(makeReq(`http://localhost:3000/api/projects/${project.id}`, { cookie: bob }), idCtx)).status,
    ).toBe(403);
    expect(
      (
        await projectPatch(
          makeReq(`http://localhost:3000/api/projects/${project.id}`, {
            method: "PATCH",
            cookie: bob,
            body: { name: "Stolen" },
          }),
          idCtx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await projectRepoPost(
          makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
            method: "POST",
            cookie: bob,
            body: { repoSource: "public", repoUrl: "https://github.com/dubinc/dub" },
          }),
          idCtx,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await projectDelete(
          makeReq(`http://localhost:3000/api/projects/${project.id}`, {
            method: "DELETE",
            cookie: bob,
          }),
          idCtx,
        )
      ).status,
    ).toBe(403);

    // Bob's list is empty
    const bobList = (await (
      await projectsGet(makeReq("http://localhost:3000/api/projects", { cookie: bob }))
    ).json()) as ListProjectsResponse;
    expect(bobList.projects).toEqual([]);

    // Alice lists her project
    const aliceList = (await (
      await projectsGet(makeReq("http://localhost:3000/api/projects", { cookie: alice }))
    ).json()) as ListProjectsResponse;
    expect(aliceList.projects.map((p) => p.id)).toEqual([project.id]);

    // Rename
    const renameRes = await projectPatch(
      makeReq(`http://localhost:3000/api/projects/${project.id}`, {
        method: "PATCH",
        cookie: alice,
        body: { name: "Billing Platform" },
      }),
      idCtx,
    );
    expect(renameRes.status).toBe(200);
    expect(((await renameRes.json()) as ProjectResponse).project.name).toBe(
      "Billing Platform",
    );

    // Add public repo by URL (mock GitHub canonical lookup)
    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      expect(url).toBe("https://api.github.com/repos/dubinc/dub");
      return Response.json({ full_name: "dubinc/dub", default_branch: "main" });
    });
    const addRes = await projectRepoPost(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "POST",
        cookie: alice,
        body: { repoSource: "public", repoUrl: "https://github.com/dubinc/dub" },
      }),
      idCtx,
    );
    expect(addRes.status).toBe(200);
    expect(((await addRes.json()) as ProjectResponse).project.repos).toHaveLength(2);

    // GET /api/workspaces/[id] returns new fields + repoGraphsByRepo
    const wsRes = await workspaceGet(
      makeReq(`http://localhost:3000/api/workspaces/${project.id}`, { cookie: alice }),
      idCtx,
    );
    expect(wsRes.status).toBe(200);
    const hydrated = (await wsRes.json()) as HydratedWorkspacePayload;
    expect(hydrated.workspace.name).toBe("Billing Platform");
    expect(hydrated.workspace.repos).toHaveLength(2);
    expect(hydrated.repoGraphsByRepo).toEqual({});

    // Demo still works on GET /api/workspaces/demo-dub (unauthenticated)
    const demoRes = await workspaceGet(
      makeReq(`http://localhost:3000/api/workspaces/${DEMO_WORKSPACE_ID}`),
      { params: Promise.resolve({ id: DEMO_WORKSPACE_ID }) },
    );
    expect(demoRes.status).toBe(200);
    const demoHydrated = (await demoRes.json()) as HydratedWorkspacePayload;
    expect(demoHydrated.workspace.name).toBe("dubinc/dub");
    expect(demoHydrated.workspace.repos).toHaveLength(1);
    expect(demoHydrated.repoGraphsByRepo["dubinc/dub"]).toBeDefined();

    // Remove repo by body
    const rmRes = await projectRepoDelete(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "DELETE",
        cookie: alice,
        body: { repoFullName: "dubinc/dub" },
      }),
      idCtx,
    );
    expect(rmRes.status).toBe(200);
    expect(((await rmRes.json()) as ProjectResponse).project.repos).toHaveLength(1);

    // Delete project
    const delRes = await projectDelete(
      makeReq(`http://localhost:3000/api/projects/${project.id}`, {
        method: "DELETE",
        cookie: alice,
      }),
      idCtx,
    );
    expect(delRes.status).toBe(200);
    expect(
      (await projectGet(makeReq(`http://localhost:3000/api/projects/${project.id}`, { cookie: alice }), idCtx)).status,
    ).toBe(404);
  });

  it("paginates /user/repos, refreshes on 401, excludes attached repos, and ranks suggestions", async () => {
    const alice = makeSessionCookie("101", "alice");
    const bob = makeSessionCookie("202", "bob");

    const projRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: alice,
        body: {
          name: "Billing",
          repos: [{ repoSource: "oauth", repoFullName: "acme/billing-api" }],
        },
      }),
    );
    const { project } = (await projRes.json()) as ProjectResponse;

    // Foreign projectId returns 403 before calling GitHub
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const forbidden = await suggestionsGet(
      makeReq(
        `http://localhost:3000/api/repos/suggestions?projectId=${project.id}`,
        { cookie: bob },
      ),
    );
    expect(forbidden.status).toBe(403);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Seed demo workspace to verify demo cannot be queried via projectId
    await createWorkspace({
      id: "demo-dub",
      ownerType: "demo",
      ownerId: "system",
      repoSource: "public",
      repoFullName: "dubinc/dub",
    });

    let repoCalls = 0;
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("https://api.github.com/user/repos")) {
        repoCalls++;
        if (repoCalls === 1) {
          return new Response(JSON.stringify({ message: "Bad credentials" }), {
            status: 401,
          });
        }
        if (!url.includes("page=2")) {
          return new Response(
            JSON.stringify([
              {
                id: 1,
                full_name: "acme/billing-api",
                owner: { login: "acme" },
                default_branch: "main",
                private: true,
                description: "Core billing API",
                language: "TypeScript",
                topics: ["billing", "payments"],
                pushed_at: "2026-12-10T00:00:00.000Z",
              },
              {
                id: 2,
                full_name: "other/notes",
                owner: { login: "other" },
                default_branch: "main",
                private: false,
                description: "Personal notes",
                language: "Markdown",
                topics: [],
                pushed_at: "2024-01-01T00:00:00.000Z",
              },
            ]),
            {
              status: 200,
              headers: {
                link: '<https://api.github.com/user/repos?page=2&per_page=100>; rel="next"',
              },
            },
          );
        }
        // Page 2
        return new Response(
          JSON.stringify([
            {
              id: 3,
              full_name: "acme/billing-web",
              owner: { login: "acme" },
              default_branch: "main",
              private: true,
              fork: true,
              archived: false,
              description: "Billing dashboard",
              language: "TypeScript",
              topics: ["payments"],
              pushed_at: "2026-12-15T00:00:00.000Z",
            },
          ]),
          { status: 200 },
        );
      }
      if (url === "https://github.com/login/oauth/access_token") {
        return new Response(
          JSON.stringify({
            access_token: "ghu_refreshed_token_9999999999",
            refresh_token: "ghr_refreshed_token_9999999999",
            expires_in: 28800,
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const res = await suggestionsGet(
      makeReq(
        `http://localhost:3000/api/repos/suggestions?projectId=${project.id}&limit=5`,
        { cookie: alice },
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as RepoSuggestionsResponse;

    expect(body.totalCandidates).toBe(2);
    expect(body.suggestions.map((s) => s.repo.fullName)).toEqual([
      "acme/billing-web",
      "other/notes",
    ]);
    expect(body.suggestions[0].reason).toContain("“billing”");
    expect(body.suggestions[0].reason).toContain("acme/billing-api");
    expect(body.suggestions[0].repo.fork).toBe(true);
    expect(body.suggestions[0].repo.archived).toBe(false);

    // Refreshed session cookie was written back
    const setCookie = res.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${SESSION_COOKIES.GITHUB_SESSION_COOKIE}=v1.`);
    const cookieVal = /signalspec_gh_session=([^;]+)/.exec(setCookie)?.[1];
    const decoded = decryptPayload<GitHubSessionPayload>(cookieVal!);
    expect(decoded?.accessToken).toBe("ghu_refreshed_token_9999999999");

    // `q` filters candidates by fullName or description before ranking & limit
    const qDescRes = await suggestionsGet(
      makeReq(
        `http://localhost:3000/api/repos/suggestions?projectId=${project.id}&limit=1&q=personal`,
        { cookie: alice },
      ),
    );
    expect(qDescRes.status).toBe(200);
    const qDescBody = (await qDescRes.json()) as RepoSuggestionsResponse;
    expect(qDescBody.totalCandidates).toBe(1);
    expect(qDescBody.suggestions.map((s) => s.repo.fullName)).toEqual([
      "other/notes",
    ]);

    const qNameRes = await suggestionsGet(
      makeReq(
        `http://localhost:3000/api/repos/suggestions?projectId=${project.id}&limit=1&q=BILLING-WEB`,
        { cookie: alice },
      ),
    );
    expect(qNameRes.status).toBe(200);
    const qNameBody = (await qNameRes.json()) as RepoSuggestionsResponse;
    expect(qNameBody.totalCandidates).toBe(1);
    expect(qNameBody.suggestions.map((s) => s.repo.fullName)).toEqual([
      "acme/billing-web",
    ]);
  });

  it("redirects GitHub OAuth login/callback to /projects by default and blocks open redirects", async () => {
    // 1. Login without returnTo stores /projects in state cookie
    const loginRes = await githubLoginGet(
      makeReq("http://localhost:3000/api/auth/github/login"),
    );
    expect(loginRes.status).toBe(302);
    const stateCookie = loginRes.headers.get("set-cookie") ?? "";
    const stateCookieVal = /signalspec_gh_oauth_state=([^;]+)/.exec(
      stateCookie,
    )?.[1];
    const stored = decryptPayload<{ state: string; returnTo: string }>(
      stateCookieVal!,
    );
    expect(stored?.returnTo).toBe(DEFAULT_POST_AUTH_PATH);

    // 2. Login with unsafe open-redirect returnTo falls back to /projects
    const evilLogin = await githubLoginGet(
      makeReq(
        "http://localhost:3000/api/auth/github/login?returnTo=//evil.example.com",
      ),
    );
    const evilVal = /signalspec_gh_oauth_state=([^;]+)/.exec(
      evilLogin.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(
      decryptPayload<{ returnTo: string }>(evilVal!)?.returnTo,
    ).toBe(DEFAULT_POST_AUTH_PATH);

    // 3. Callback redirects to /projects (and falls back to /projects if tampered state had unsafe returnTo)
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://github.com/login/oauth/access_token") {
        return new Response(
          JSON.stringify({ access_token: "ghu_cb_token_1234567890" }),
          { status: 200 },
        );
      }
      if (url === "https://api.github.com/user") {
        return new Response(JSON.stringify({ id: 555, login: "octocat" }), {
          status: 200,
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const cbRes = await githubCallbackGet(
      makeReq(
        `http://localhost:3000/api/auth/github/callback?code=abc&state=${stored!.state}`,
        {
          cookie: `${SESSION_COOKIES.GITHUB_OAUTH_STATE_COOKIE}=${stateCookieVal}`,
        },
      ),
    );
    expect(cbRes.status).toBe(302);
    expect(cbRes.headers.get("location")).toBe("http://localhost:3000/projects");
  });

  it("preserves rotated OAuth session cookie on error responses in suggestions and private-list", async () => {
    const alice = makeSessionCookie("101", "alice");

    // 1. suggestions: page 1 returns 401 -> refresh -> page 1 succeeds with next link -> page 2 returns 403 rate limit
    let pageCalls = 0;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({
          access_token: "ghu_rotated_sugg_111",
          refresh_token: "ghr_rotated_sugg_111",
          expires_in: 28800,
        });
      }
      if (url.startsWith("https://api.github.com/user/repos")) {
        pageCalls++;
        if (pageCalls === 1) {
          return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
        }
        if (pageCalls === 2) {
          return new Response(
            JSON.stringify([
              {
                id: 10,
                full_name: "acme/billing-a",
                owner: { login: "acme" },
                default_branch: "main",
                private: false,
                description: null,
              },
            ]),
            {
              status: 200,
              headers: {
                link: '<https://api.github.com/user/repos?page=2&per_page=100>; rel="next"',
              },
            },
          );
        }
        return new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
          status: 403,
          headers: { "x-ratelimit-remaining": "0" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const suggErrRes = await suggestionsGet(
      makeReq("http://localhost:3000/api/repos/suggestions?name=billing", { cookie: alice }),
    );
    expect(suggErrRes.status).toBe(429);
    const suggCookieVal = /signalspec_gh_session=([^;]+)/.exec(
      suggErrRes.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(decryptPayload<GitHubSessionPayload>(suggCookieVal!)?.refreshToken).toBe(
      "ghr_rotated_sugg_111",
    );

    // 2. private-list: 401 -> refresh -> retry returns 403 -> cookie still preserved
    let listCalls = 0;
    fetchSpy.mockImplementation(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === "https://github.com/login/oauth/access_token") {
        return Response.json({
          access_token: "ghu_rotated_list_222",
          refresh_token: "ghr_rotated_list_222",
          expires_in: 28800,
        });
      }
      if (url.startsWith("https://api.github.com/user/repos")) {
        listCalls++;
        if (listCalls === 1) {
          return new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 });
        }
        return new Response(JSON.stringify({ message: "Forbidden" }), { status: 403 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const listErrRes = await privateListGet(
      makeReq("http://localhost:3000/api/repos/private-list", { cookie: alice }),
    );
    expect(listErrRes.status).toBe(403);
    const listCookieVal = /signalspec_gh_session=([^;]+)/.exec(
      listErrRes.headers.get("set-cookie") ?? "",
    )?.[1];
    expect(decryptPayload<GitHubSessionPayload>(listCookieVal!)?.refreshToken).toBe(
      "ghr_rotated_list_222",
    );
  });

  it("POST /api/projects/[id]/repos resolves canonical full_name and defaultBranch from GitHub and returns 404/502 on failure", async () => {
    process.env.GITHUB_PUBLIC_PAT = "ghp_testpat1234567890";
    const alice = makeSessionCookie("101", "alice");

    const { project } = (await (
      await projectsPost(
        makeReq("http://localhost:3000/api/projects", {
          method: "POST",
          cookie: alice,
          body: { name: "Canonical" },
        }),
      )
    ).json()) as ProjectResponse;
    const idCtx = { params: Promise.resolve({ id: project.id }) };

    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (url === "https://api.github.com/repos/Acme/Web") {
        expect(authHeader).toBe("Bearer ghp_testpat1234567890");
        return Response.json({ full_name: "acme/web", default_branch: "develop" });
      }
      if (url === "https://api.github.com/repos/acme/missing") {
        return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      }
      if (url === "https://api.github.com/repos/acme/broken") {
        return new Response(JSON.stringify({ message: "Internal Error" }), { status: 500 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    // Public repo resolves canonical case + default branch
    const okRes = await projectRepoPost(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "POST",
        cookie: alice,
        body: { repoSource: "public", repoFullName: "Acme/Web" },
      }),
      idCtx,
    );
    expect(okRes.status).toBe(200);
    const added = ((await okRes.json()) as ProjectResponse).project;
    expect(added.repos).toHaveLength(1);
    expect(added.repos[0].repoFullName).toBe("acme/web");
    expect(added.repos[0].defaultBranch).toBe("develop");

    // 404 when GitHub repo is not found (does not store)
    const notFoundRes = await projectRepoPost(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "POST",
        cookie: alice,
        body: { repoSource: "public", repoFullName: "acme/missing" },
      }),
      idCtx,
    );
    expect(notFoundRes.status).toBe(404);

    // 502 when GitHub upstream fails (does not store)
    const badGwRes = await projectRepoPost(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "POST",
        cookie: alice,
        body: { repoSource: "oauth", repoFullName: "acme/broken" },
      }),
      idCtx,
    );
    expect(badGwRes.status).toBe(502);

    const reloaded = ((await (
      await projectGet(makeReq(`http://localhost:3000/api/projects/${project.id}`, { cookie: alice }), idCtx)
    ).json()) as ProjectResponse).project;
    expect(reloaded.repos.map((r) => r.repoFullName)).toEqual(["acme/web"]);
    expect(fetchSpy).toHaveBeenCalledTimes(3);
  });

  it("gates second project and private oauth repos behind Pro (402 PRO_REQUIRED)", async () => {
    mockIsProActive.mockResolvedValue(false);
    const alice = makeSessionCookie("101", "alice");

    // First project with a public repo succeeds on Free
    const firstRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: alice,
        body: {
          name: "First",
          repos: [{ repoSource: "public", repoFullName: "acme/public-web" }],
        },
      }),
    );
    expect(firstRes.status).toBe(201);
    const { project } = (await firstRes.json()) as ProjectResponse;

    // Second project on Free -> 402 PRO_REQUIRED (projects)
    const secondRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: alice,
        body: {
          name: "Second",
          repos: [{ repoSource: "public", repoFullName: "acme/other" }],
        },
      }),
    );
    expect(secondRes.status).toBe(402);
    expect(await secondRes.json()).toMatchObject({
      code: "PRO_REQUIRED",
      feature: "projects",
    });

    // Adding an oauth private repo to an existing project on Free -> 402 PRO_REQUIRED (private_repos)
    const oauthAttachRes = await projectRepoPost(
      makeReq(`http://localhost:3000/api/projects/${project.id}/repos`, {
        method: "POST",
        cookie: alice,
        body: { repoSource: "oauth", repoFullName: "acme/private-api" },
      }),
      { params: Promise.resolve({ id: project.id }) },
    );
    expect(oauthAttachRes.status).toBe(402);
    expect(await oauthAttachRes.json()).toMatchObject({
      code: "PRO_REQUIRED",
      feature: "private_repos",
    });

    // Creating first project for a different Free user with an oauth repo -> 402 PRO_REQUIRED (private_repos)
    const bob = makeSessionCookie("202", "bob");
    const bobOauthRes = await projectsPost(
      makeReq("http://localhost:3000/api/projects", {
        method: "POST",
        cookie: bob,
        body: {
          name: "Private First",
          repos: [{ repoSource: "oauth", repoFullName: "acme/secret" }],
        },
      }),
    );
    expect(bobOauthRes.status).toBe(402);
    expect(await bobOauthRes.json()).toMatchObject({
      code: "PRO_REQUIRED",
      feature: "private_repos",
    });
  });
});
