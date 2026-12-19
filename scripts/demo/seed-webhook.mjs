#!/usr/bin/env node
/**
 * Seeds feedback items into SignalSpec via the real webhook endpoint:
 *   POST <baseUrl>/api/webhooks/feedback/<workspaceId>
 *
 * Usage:
 *   node scripts/demo/seed-webhook.mjs --workspace-id <id> --token <webhookToken>
 *   node scripts/demo/seed-webhook.mjs --dry-run
 *
 * Optional flags / env vars:
 *   --base-url <url>     (default: SIGNALSPEC_BASE_URL or https://signalspec-enndsztika-el.a.run.app)
 *   --workspace-id <id>  (default: SIGNALSPEC_WORKSPACE_ID)
 *   --token <token>      (default: SIGNALSPEC_WEBHOOK_TOKEN, sent as x-signalspec-webhook-token)
 *   --file <path>        (default: scripts/demo/nlf-6-feedback.json)
 *   --delay-ms <ms>      (default: 75)
 *   --dry-run            Validate and summarize payloads without sending HTTP requests
 */

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

const DEFAULT_BASE_URL = "https://signalspec-enndsztika-el.a.run.app";
const DEFAULT_FILE = "scripts/demo/nlf-6-feedback.json";
const VALID_PROVIDERS = new Set(["intercom", "slack", "zendesk", "discord"]);
const VALID_SEGMENTS = new Set(["enterprise", "default"]);

function parseArgs(argv) {
  const args = {
    baseUrl: process.env.SIGNALSPEC_BASE_URL || DEFAULT_BASE_URL,
    workspaceId: process.env.SIGNALSPEC_WORKSPACE_ID || "",
    token: process.env.SIGNALSPEC_WEBHOOK_TOKEN || "",
    file: DEFAULT_FILE,
    delayMs: 75,
    dryRun: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--dry-run") {
      args.dryRun = true;
    } else if (flag === "--base-url") {
      args.baseUrl = argv[++i] ?? "";
    } else if (flag === "--workspace-id") {
      args.workspaceId = argv[++i] ?? "";
    } else if (flag === "--token") {
      args.token = argv[++i] ?? "";
    } else if (flag === "--file") {
      args.file = argv[++i] ?? "";
    } else if (flag === "--delay-ms") {
      args.delayMs = Number(argv[++i] ?? "75");
    } else {
      throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

function validateItem(item, index) {
  if (!item || typeof item !== "object") {
    throw new Error(`Item ${index}: must be an object`);
  }
  if (!VALID_PROVIDERS.has(item.provider)) {
    throw new Error(`Item ${index}: invalid provider "${item.provider}"`);
  }
  if (typeof item.text !== "string" || item.text.trim().length === 0) {
    throw new Error(`Item ${index}: text must be a non-empty string`);
  }
  if (item.segment !== undefined && !VALID_SEGMENTS.has(item.segment)) {
    throw new Error(`Item ${index}: invalid segment "${item.segment}"`);
  }
}

function sleep(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const raw = await readFile(resolve(process.cwd(), args.file), "utf8");
  const items = JSON.parse(raw);

  if (!Array.isArray(items) || items.length === 0) {
    throw new Error(`Expected a non-empty JSON array in ${args.file}`);
  }
  items.forEach(validateItem);

  const byProvider = {};
  let enterpriseCount = 0;
  for (const item of items) {
    byProvider[item.provider] = (byProvider[item.provider] ?? 0) + 1;
    if (item.segment === "enterprise") enterpriseCount += 1;
  }

  process.stdout.write(
    `Loaded ${items.length} items from ${args.file} (${enterpriseCount} enterprise) — channels: ${JSON.stringify(byProvider)}\n`,
  );

  if (args.dryRun) {
    process.stdout.write("Dry run OK. No requests sent.\n");
    return;
  }

  if (!args.workspaceId) {
    throw new Error("Missing --workspace-id (or SIGNALSPEC_WORKSPACE_ID).");
  }

  const base = args.baseUrl.replace(/\/+$/, "");
  const endpoint = `${base}/api/webhooks/feedback/${encodeURIComponent(args.workspaceId)}`;
  const headers = { "content-type": "application/json" };
  if (args.token) {
    headers["x-signalspec-webhook-token"] = args.token;
  }

  let inserted = 0;
  let duplicates = 0;
  let failed = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(item),
    });

    if (res.ok) {
      const body = await res.json();
      if (body.duplicate) {
        duplicates += 1;
      } else {
        inserted += 1;
      }
      process.stdout.write(
        `[${i + 1}/${items.length}] ${res.status} ${item.externalId ?? item.provider}${body.duplicate ? " (duplicate)" : ""}\n`,
      );
    } else {
      failed += 1;
      const errText = await res.text();
      process.stderr.write(
        `[${i + 1}/${items.length}] FAIL ${res.status} ${item.externalId ?? item.provider}: ${errText}\n`,
      );
      if (res.status === 401 || res.status === 403 || res.status === 404) {
        process.stderr.write("Stopping early due to auth/target error.\n");
        break;
      }
    }

    if (args.delayMs > 0 && i < items.length - 1) {
      await sleep(args.delayMs);
    }
  }

  process.stdout.write(
    `Done: ${inserted} inserted, ${duplicates} duplicates, ${failed} failed.\n`,
  );
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
