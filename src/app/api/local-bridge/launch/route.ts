import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { NextRequest, NextResponse } from "next/server";
import {
  isLocalBridgeEnabled,
  readAnonSession,
  readGitHubSession,
  redactSecrets,
  verifyBearerTokenConstantTime,
} from "@/lib/security/crypto";
import type {
  LocalBridgeLaunchRequest,
  LocalBridgeLaunchResponse,
} from "@/types/signalspec";

export const dynamic = "force-dynamic";

const SAFE_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_SPEC_MARKDOWN_BYTES = 250 * 1024; // 250 KB hard cap

const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);
const ALLOWED_LOOPBACK_IPS = new Set([
  "127.0.0.1",
  "::1",
  "[::1]",
  "::ffff:127.0.0.1",
  "localhost",
]);

function extractHostHostname(rawHost: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (!trimmed) return "";

  if (trimmed.startsWith("[")) {
    const closeIdx = trimmed.indexOf("]");
    if (closeIdx === -1) return "";
    const remainder = trimmed.slice(closeIdx + 1);
    if (remainder.length > 0 && !/^:\d+$/.test(remainder)) {
      return "";
    }
    return trimmed.slice(0, closeIdx + 1);
  }

  const colonParts = trimmed.split(":");
  if (colonParts.length > 2) {
    return "";
  }
  if (colonParts.length === 2 && !/^\d+$/.test(colonParts[1])) {
    return "";
  }
  return colonParts[0];
}

function hasNonLoopbackForwardedIp(req: NextRequest): boolean {
  const xff = req.headers.get("x-forwarded-for");
  if (xff && xff.trim().length > 0) {
    const hops = xff
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    if (hops.some((hop) => !ALLOWED_LOOPBACK_IPS.has(hop))) {
      return true;
    }
  }

  const realIp = req.headers.get("x-real-ip")?.trim().toLowerCase();
  if (realIp && !ALLOWED_LOOPBACK_IPS.has(realIp)) {
    return true;
  }

  const forwardedHost = req.headers.get("x-forwarded-host")?.trim();
  if (forwardedHost) {
    const fwdHostname = extractHostHostname(forwardedHost);
    if (!ALLOWED_LOOPBACK_HOSTS.has(fwdHostname)) {
      return true;
    }
  }

  return false;
}

function extractActualBridgeToken(req: NextRequest): string {
  const authHeader = req.headers.get("authorization")?.trim() ?? "";
  if (authHeader.length > 0) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return req.headers.get("x-local-bridge-token")?.trim() ?? "";
}

function isSameDirectoryPath(a: string, b: string): boolean {
  return path.relative(a, b) === "";
}

function isStrictlyInsideDir(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function spawnClaudeDetached(
  relativeSpecPath: string,
  cwd: string,
): Promise<{ launched: boolean; pid?: number; errorCode?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: {
      launched: boolean;
      pid?: number;
      errorCode?: string;
    }) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    try {
      const child = spawn(
        "claude",
        [`Implement the verified specification at ${relativeSpecPath}`],
        {
          cwd,
          shell: false,
          detached: true,
          stdio: "ignore",
        },
      );

      // Attach error listener synchronously so ENOENT never causes an unhandled crash
      child.once("error", (err: NodeJS.ErrnoException) => {
        finish({ launched: false, errorCode: err.code ?? "SPAWN_ERROR" });
      });

      child.once("spawn", () => {
        try {
          child.unref();
        } catch {
          // ignore unref errors in test mocks
        }
        finish({ launched: true, pid: child.pid });
      });
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code ?? "SPAWN_ERROR";
      finish({ launched: false, errorCode: code });
    }
  });
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  // ==========================================================================
  // GUARDRAIL 1: Explicit Dev-Only Env Flag + Strict Loopback Host/IP Only
  // ==========================================================================
  if (!isLocalBridgeEnabled()) {
    return NextResponse.json(
      {
        error:
          "Local Agent Bridge is disabled. It is only available in non-production environments when ENABLE_LOCAL_AGENT_BRIDGE=true.",
        code: "LOCAL_BRIDGE_DISABLED",
      },
      { status: 403 },
    );
  }

  const rawHost = req.headers.get("host") ?? req.nextUrl.host ?? "";
  const hostname = extractHostHostname(rawHost);
  if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) {
    return NextResponse.json(
      {
        error:
          "Local Agent Bridge only accepts requests bound to loopback hosts (127.0.0.1, localhost, or [::1]).",
        code: "LOCAL_BRIDGE_LOOPBACK_ONLY",
      },
      { status: 403 },
    );
  }

  if (hasNonLoopbackForwardedIp(req)) {
    return NextResponse.json(
      {
        error:
          "External proxied requests are strictly forbidden on the Local Agent Bridge.",
        code: "LOCAL_BRIDGE_EXTERNAL_FORBIDDEN",
      },
      { status: 403 },
    );
  }

  // ==========================================================================
  // GUARDRAIL 2: Per-Session Random Bearer Token (Constant-Time Verification)
  // ==========================================================================
  const expectedToken =
    readGitHubSession(req)?.localBridgeToken ??
    readAnonSession(req)?.localBridgeToken ??
    "";
  const actualToken = extractActualBridgeToken(req);

  if (!verifyBearerTokenConstantTime(expectedToken, actualToken)) {
    return NextResponse.json(
      {
        error: "Invalid or missing per-session Local Agent Bridge bearer token.",
        code: "LOCAL_BRIDGE_UNAUTHORIZED",
      },
      { status: 401 },
    );
  }

  // ==========================================================================
  // GUARDRAIL 3: Allowlisted TARGET_REPO_DIR + Strict Safe Slug Containment
  // ==========================================================================
  let body: LocalBridgeLaunchRequest;
  try {
    body = (await req.json()) as LocalBridgeLaunchRequest;
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body.", code: "INVALID_JSON" },
      { status: 400 },
    );
  }

  const configuredTargetDir = process.env.TARGET_REPO_DIR?.trim();
  if (!configuredTargetDir) {
    return NextResponse.json(
      {
        error: "TARGET_REPO_DIR must be configured to use the Local Agent Bridge.",
        code: "TARGET_REPO_DIR_UNCONFIGURED",
      },
      { status: 403 },
    );
  }

  let realTargetDir: string;
  try {
    realTargetDir = await fs.realpath(configuredTargetDir);
    const stat = await fs.stat(realTargetDir);
    if (!stat.isDirectory()) {
      return NextResponse.json(
        {
          error: "Configured TARGET_REPO_DIR is not a valid directory.",
          code: "TARGET_REPO_DIR_INVALID",
        },
        { status: 403 },
      );
    }
  } catch {
    return NextResponse.json(
      {
        error: "Configured TARGET_REPO_DIR does not exist or is inaccessible.",
        code: "TARGET_REPO_DIR_INVALID",
      },
      { status: 403 },
    );
  }

  if (typeof body.targetRepoDir === "string" && body.targetRepoDir.trim().length > 0) {
    let requestedRealDir: string;
    try {
      requestedRealDir = await fs.realpath(body.targetRepoDir.trim());
    } catch {
      return NextResponse.json(
        {
          error: "Requested targetRepoDir does not match the allowlisted TARGET_REPO_DIR.",
          code: "TARGET_REPO_DIR_MISMATCH",
        },
        { status: 403 },
      );
    }

    if (!isSameDirectoryPath(realTargetDir, requestedRealDir)) {
      return NextResponse.json(
        {
          error: "Requested targetRepoDir is not equal to the allowlisted TARGET_REPO_DIR.",
          code: "TARGET_REPO_DIR_MISMATCH",
        },
        { status: 403 },
      );
    }
  }

  const slug = typeof body.slug === "string" ? body.slug.trim() : "";
  if (!SAFE_SLUG_REGEX.test(slug)) {
    return NextResponse.json(
      {
        error:
          "Invalid spec slug. Must be lowercase alphanumeric/kebab-case matching /^[a-z0-9][a-z0-9-]{0,62}$/.",
        code: "INVALID_SPEC_SLUG",
      },
      { status: 400 },
    );
  }

  const specMarkdown = typeof body.specMarkdown === "string" ? body.specMarkdown : "";
  if (specMarkdown.trim().length === 0) {
    return NextResponse.json(
      {
        error: "specMarkdown is required and must be non-empty.",
        code: "EMPTY_SPEC_MARKDOWN",
      },
      { status: 400 },
    );
  }

  const specByteLength = Buffer.byteLength(specMarkdown, "utf8");
  if (specByteLength > MAX_SPEC_MARKDOWN_BYTES) {
    return NextResponse.json(
      {
        error: `specMarkdown (${specByteLength} bytes) exceeds the 250 KB safety limit.`,
        code: "SPEC_TOO_LARGE",
      },
      { status: 413 },
    );
  }

  // Ensure `<realTargetDir>/.claude/specs/` exists and stays strictly inside allowlisted root
  const specsDir = path.join(realTargetDir, ".claude", "specs");
  let realSpecsDir: string;
  try {
    await fs.mkdir(specsDir, { recursive: true });
    realSpecsDir = await fs.realpath(specsDir);
  } catch (err) {
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to prepare .claude/specs directory.",
        ),
        code: "SPEC_DIR_ERROR",
      },
      { status: 500 },
    );
  }

  if (!isStrictlyInsideDir(realTargetDir, realSpecsDir)) {
    return NextResponse.json(
      {
        error: "Resolved .claude/specs directory escapes TARGET_REPO_DIR.",
        code: "PATH_TRAVERSAL_BLOCKED",
      },
      { status: 403 },
    );
  }

  const targetSpecPath = path.resolve(realSpecsDir, `${slug}.md`);
  if (
    !isStrictlyInsideDir(realSpecsDir, targetSpecPath) ||
    path.dirname(targetSpecPath) !== realSpecsDir
  ) {
    return NextResponse.json(
      {
        error: "Resolved spec file path escapes .claude/specs directory.",
        code: "PATH_TRAVERSAL_BLOCKED",
      },
      { status: 403 },
    );
  }

  // Reject pre-existing symlinks at the target file path
  try {
    const existingStat = await fs.lstat(targetSpecPath);
    if (existingStat.isSymbolicLink()) {
      return NextResponse.json(
        {
          error: "Refusing to write spec through a symbolic link.",
          code: "SYMLINK_TARGET_BLOCKED",
        },
        { status: 403 },
      );
    }
  } catch {
    // File does not exist yet — safe to create
  }

  // ==========================================================================
  // GUARDRAIL 4: Safe File Write + `spawn("claude", [...], { shell: false })`
  // ==========================================================================
  try {
    await fs.writeFile(targetSpecPath, specMarkdown, "utf8");
  } catch (err) {
    return NextResponse.json(
      {
        error: redactSecrets(
          err instanceof Error ? err.message : "Failed to write specification file.",
        ),
        code: "SPEC_WRITE_FAILED",
      },
      { status: 500 },
    );
  }

  const relativeSpecPath = `.claude/specs/${slug}.md`;
  const cliCommand = `claude "Implement the verified specification at ${relativeSpecPath}"`;

  if (body.dryRun === true) {
    const response: LocalBridgeLaunchResponse = {
      launched: false,
      specFilePath: relativeSpecPath,
      cliCommand,
      message: "Spec written (dry run).",
    };
    return NextResponse.json(response, { status: 200 });
  }

  const spawnResult = await spawnClaudeDetached(relativeSpecPath, realTargetDir);

  if (!spawnResult.launched) {
    const response: LocalBridgeLaunchResponse = {
      launched: false,
      specFilePath: relativeSpecPath,
      cliCommand,
      message: `Wrote ${relativeSpecPath} (claude CLI not found on PATH; run command manually).`,
    };
    return NextResponse.json(response, { status: 200 });
  }

  const response: LocalBridgeLaunchResponse = {
    launched: true,
    pid: spawnResult.pid,
    specFilePath: relativeSpecPath,
    cliCommand,
    message: `Wrote ${relativeSpecPath} and launched local Claude Code agent.`,
  };
  return NextResponse.json(response, { status: 200 });
}
