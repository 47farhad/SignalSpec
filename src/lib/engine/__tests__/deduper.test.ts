import { describe, expect, it } from "vitest";
import { STAGE_1_LIMITS } from "../../constants";
import type { SignalUnit } from "../../../types/signalspec";
import {
  PayloadTooLargeError,
  deduplicateSignals,
  mapScrubbedSpanToRaw,
  parseFeedbackCsv,
  scrubFeedbackInput,
  sha256HexSync,
  splitFeedbackItems,
  tokenJaccardSimilarity,
  utf8ByteLength,
} from "../deduper";

function makeSignal(overrides: Partial<SignalUnit>): SignalUnit {
  return {
    id: "S-01",
    verbatimQuote: "Workspace invite links expire before new teammates accept them.",
    sourceOffset: [0, 62],
    authorId: null,
    segment: "default",
    sourceLabel: "Intercom",
    type: "workflow_friction",
    sentiment: "frustrated",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: ["src/app/api/invites/route.ts"],
    verified: true,
    ...overrides,
  };
}

describe("deduper.ts — Stage 1 Pure Deterministic Ingestion & Dedup", () => {
  describe("sha256HexSync (FIPS 180-4 NIST vectors)", () => {
    it("matches NIST SHA-256 test vectors for empty, short, multi-block, and UTF-8 strings", () => {
      expect(sha256HexSync("")).toBe(
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
      );
      expect(sha256HexSync("abc")).toBe(
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
      );
      expect(
        sha256HexSync(
          "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
        )
      ).toBe(
        "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
      );
      // UTF-8 multi-byte vector: "hello 🌍"
      const utf8Digest = sha256HexSync("hello 🌍");
      expect(utf8Digest).toMatch(/^[0-9a-f]{64}$/);
      expect(utf8Digest).toBe(sha256HexSync("hello 🌍"));
      expect(utf8Digest).not.toBe(sha256HexSync("hello ?"));
    });
  });

  describe("PayloadTooLargeError & 150 KB ceiling", () => {
    it("throws PayloadTooLargeError (413) when raw UTF-8 byte length exceeds 150 KB", () => {
      const oversizedAscii = "a".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 1);
      expect(() => scrubFeedbackInput({ rawText: oversizedAscii })).toThrow(
        PayloadTooLargeError
      );

      try {
        scrubFeedbackInput({ rawText: oversizedAscii });
      } catch (err) {
        expect(err).toBeInstanceOf(PayloadTooLargeError);
        const e = err as PayloadTooLargeError;
        expect(e.status).toBe(413);
        expect(e.code).toBe("PAYLOAD_TOO_LARGE");
        expect(e.byteLength).toBe(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES + 1);
      }
    });

    it("measures UTF-8 byte length (not UTF-16 code units) for multi-byte characters", () => {
      // Each "€" is 3 UTF-8 bytes; 52_000 * 3 = 156_000 > 153_600 bytes
      const multibytePayload = "€".repeat(52_000);
      expect(multibytePayload.length).toBeLessThan(
        STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES
      );
      expect(() => scrubFeedbackInput({ rawText: multibytePayload })).toThrow(
        PayloadTooLargeError
      );
    });

    it("accepts payloads right at the 150 KB exact boundary", () => {
      const exactLimit = "x".repeat(STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES);
      const res = scrubFeedbackInput({ rawText: exactLimit });
      expect(res.rawInputTruncated.length).toBe(
        STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES
      );
      expect(res.scrubbedInputHash).toMatch(/^[0-9a-f]{64}$/);
    });
  });

  describe("parseFeedbackCsv (RFC-4180)", () => {
    it("parses quoted commas, embedded newlines, escaped quotes, and auto-detects columns", () => {
      const csv = [
        "\uFEFFemail,plan,channel,feedback",
        'alice@acme.io,Enterprise,Intercom,"Invites fail, and ""admin"" role cannot re-send them.\nWe are blocked on onboarding."',
        "bob@startup.dev,Starter,GitHub Issue #412,Export CSV button times out over 5k rows.",
        "carol@corp.com,enterprise_annual,Discord,+1",
        ",,,   ",
      ].join("\r\n");

      const rows = parseFeedbackCsv(csv);
      expect(rows).toHaveLength(3);

      expect(rows[0]).toEqual({
        text: 'Invites fail, and "admin" role cannot re-send them.\nWe are blocked on onboarding.',
        authorId: "alice@acme.io",
        segment: "enterprise",
        sourceLabel: "Intercom",
      });

      expect(rows[1]).toEqual({
        text: "Export CSV button times out over 5k rows.",
        authorId: "bob@startup.dev",
        segment: "default",
        sourceLabel: "GitHub Issue #412",
      });

      expect(rows[2]).toEqual({
        text: "+1",
        authorId: "carol@corp.com",
        segment: "enterprise",
        sourceLabel: "Discord",
      });
    });

    it("returns empty array for blank CSV input", () => {
      expect(parseFeedbackCsv("   \n  ")).toEqual([]);
    });
  });

  describe("scrubFeedbackInput — noise scrubbing, secret redaction & offsetMap", () => {
    it("strips greetings, signatures, ticket metadata, and low-signal replies while keeping real feedback", () => {
      const raw = [
        "Ticket ID: ZD-9041",
        "Status: Open",
        "Hi team,",
        "Our enterprise admins need SCIM group sync or we will churn at renewal.",
        "Best regards,",
        "Jordan Blake",
        "VP of IT, Acme Corp",
        "",
        "Thanks!",
        "+1",
        "bump",
        "following",
        "me too",
        "",
        "Hello support, CSV export drops custom domain columns every single time.",
        "-- ",
        "Taylor Chen",
        "Sent from my iPhone",
      ].join("\n");

      const result = scrubFeedbackInput({ rawText: raw });

      expect(result.scrubbedBuffer).toContain(
        "Our enterprise admins need SCIM group sync or we will churn at renewal."
      );
      expect(result.scrubbedBuffer).toContain(
        "CSV export drops custom domain columns every single time."
      );
      expect(result.scrubbedBuffer).not.toContain("Ticket ID");
      expect(result.scrubbedBuffer).not.toContain("Best regards");
      expect(result.scrubbedBuffer).not.toContain("Jordan Blake");
      expect(result.scrubbedBuffer).not.toContain("Sent from my iPhone");
      expect(result.scrubbedBuffer).not.toContain("+1");
      expect(result.scrubbedBuffer).not.toContain("bump");
      expect(result.scrubbedBuffer).not.toContain("following");
      expect(result.scrubbedBuffer).not.toContain("me too");
      expect(result.scrubbedBuffer).not.toContain("Hello support,");
      expect(result.strippedNoiseLinesCount).toBeGreaterThanOrEqual(12);

      // Verify exact offset mapping back to rawInputTruncated
      const quote =
        "CSV export drops custom domain columns every single time.";
      const scrubStart = result.scrubbedBuffer.indexOf(quote);
      expect(scrubStart).toBeGreaterThan(-1);
      const [rawStart, rawEnd] = mapScrubbedSpanToRaw(
        [scrubStart, scrubStart + quote.length],
        result.offsetMap
      );
      expect(result.rawInputTruncated.slice(rawStart, rawEnd)).toBe(quote);
    });

    it("redacts Bearer tokens, JWTs, GitHub PATs, sk- API keys, and Google API keys before LLM transmission", () => {
      const fakeBearer = "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_tok";
      const fakeJwt =
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
      const fakeGhp = "ghp_1234567890abcdef1234567890abcdef1234";
      const fakeSk = "sk-proj-abcdefghijklmnopqrstuvwxyz123456";
      const fakeGoogle = "AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe";

      const raw = [
        `Webhook fails with header ${fakeBearer} when retrying.`,
        `Auth cookie leaked token ${fakeJwt} in client logs.`,
        `Repo sync broke using ${fakeGhp} and ${fakeSk} plus ${fakeGoogle} after deploy.`,
      ].join("\n");

      const result = scrubFeedbackInput({ rawText: raw });

      expect(result.redactedSecretsCount).toBe(5);
      expect(result.scrubbedBuffer).not.toContain(fakeBearer);
      expect(result.scrubbedBuffer).not.toContain(fakeJwt);
      expect(result.scrubbedBuffer).not.toContain(fakeGhp);
      expect(result.scrubbedBuffer).not.toContain(fakeSk);
      expect(result.scrubbedBuffer).not.toContain(fakeGoogle);
      expect(result.scrubbedBuffer).toContain("Bearer [REDACTED_TOKEN]");
      expect(result.scrubbedBuffer).toContain("[REDACTED_JWT]");
      expect(result.scrubbedBuffer).toContain("[REDACTED_GITHUB_TOKEN]");
      expect(result.scrubbedBuffer).toContain("[REDACTED_API_KEY]");
      expect(result.scrubbedBuffer).toContain("[REDACTED_GOOGLE_KEY]");

      // Verify offset mapping stays accurate AFTER a length-changing redaction!
      const tailPhrase = "after deploy.";
      const tailScrubStart = result.scrubbedBuffer.indexOf(tailPhrase);
      expect(tailScrubStart).toBeGreaterThan(-1);
      const [rawStart, rawEnd] = mapScrubbedSpanToRaw(
        [tailScrubStart, tailScrubStart + tailPhrase.length],
        result.offsetMap
      );
      expect(result.rawInputTruncated.slice(rawStart, rawEnd)).toBe(tailPhrase);
    });

    it("formats structured CSV rows deterministically with metadata headers", () => {
      const res = scrubFeedbackInput({
        rows: [
          {
            text: "Hi team,\nCustom domain SSL cert provisioning is stuck in pending.",
            authorId: "ops@acme.com",
            segment: "enterprise",
            sourceLabel: "Zendesk",
          },
        ],
      });

      expect(res.scrubbedBuffer).toContain(
        "[Source: Zendesk | Author: ops@acme.com | Segment: enterprise]"
      );
      expect(res.scrubbedBuffer).toContain(
        "Custom domain SSL cert provisioning is stuck in pending."
      );
      expect(res.scrubbedBuffer).not.toContain("Hi team,");
      expect(res.scrubbedInputHash).toBe(sha256HexSync(res.scrubbedBuffer));
    });
  });

  describe("tokenJaccardSimilarity & deduplicateSignals", () => {
    it("computes accurate token-Jaccard similarity", () => {
      expect(tokenJaccardSimilarity("invite links expire fast", "invite links expire fast")).toBe(1);
      expect(tokenJaccardSimilarity("", "anything")).toBe(0);
      expect(
        tokenJaccardSimilarity(
          "Workspace invite links expire too quickly for new hires",
          "Workspace invite links expire too quickly for new hires!"
        )
      ).toBe(1);
      const sim = tokenJaccardSimilarity(
        "Need SSO SAML support for enterprise workspaces",
        "Need SSO SAML support for enterprise workspace"
      );
      expect(sim).toBeGreaterThan(0.7);
      expect(sim).toBeLessThan(1.0);
    });

    it("deduplicates near-identical authorless signals and sets authorDedupVerified: false", () => {
      const signals: SignalUnit[] = [
        makeSignal({
          id: "S-01",
          authorId: null,
          verbatimQuote:
            "Workspace invite links expire after 24 hours and break onboarding",
        }),
        makeSignal({
          id: "S-02",
          authorId: null,
          verbatimQuote:
            "Workspace invite links expire after 24 hours and break onboarding!",
        }),
        makeSignal({
          id: "S-03",
          authorId: null,
          verbatimQuote: "Analytics dashboard filters reset on page refresh",
        }),
      ];

      const dedup = deduplicateSignals(signals);
      expect(dedup.authorDedupVerified).toBe(false);
      expect(dedup.dedupedPairsCount).toBe(1);
      expect(dedup.uniqueAccountCount).toBe(2);
      expect(dedup.signals[0].duplicateOfId).toBeNull();
      expect(dedup.signals[1].duplicateOfId).toBe("S-01");
      expect(dedup.signals[2].duplicateOfId).toBeNull();
    });

    it("preserves distinct authors with identical quotes while collapsing same-author duplicates", () => {
      const signals: SignalUnit[] = [
        makeSignal({
          id: "S-01",
          authorId: "alice@acme.com",
          verbatimQuote: "Please add SAML SSO support for enterprise accounts",
        }),
        makeSignal({
          id: "S-02",
          authorId: "bob@globex.com",
          verbatimQuote: "Please add SAML SSO support for enterprise accounts",
        }),
        makeSignal({
          id: "S-03",
          authorId: "ALICE@acme.com",
          verbatimQuote: "Please add SAML SSO support for enterprise accounts!",
        }),
        makeSignal({
          id: "S-04",
          authorId: "alice@acme.com",
          verbatimQuote: "Also our webhook retries are silently failing",
        }),
      ];

      const dedup = deduplicateSignals(signals);
      expect(dedup.authorDedupVerified).toBe(true);
      expect(dedup.dedupedPairsCount).toBe(1);
      // Distinct accounts: alice@acme.com + bob@globex.com = 2
      expect(dedup.uniqueAccountCount).toBe(2);
      expect(dedup.signals[1].duplicateOfId).toBeNull();
      expect(dedup.signals[2].duplicateOfId).toBe("S-01");
      expect(dedup.signals[3].duplicateOfId).toBeNull();
    });
  });

  describe("splitFeedbackItems & utf8ByteLength", () => {
    it("splits blank-line-separated paragraphs and honors explicit itemLengths", () => {
      const joined = "Ticket one\n\nwith gap\n\nTicket two";
      expect(splitFeedbackItems(joined, [20, 10])).toEqual([
        "Ticket one\n\nwith gap",
        "Ticket two",
      ]);
      expect(splitFeedbackItems("Alpha\n\nBeta\n\nGamma")).toEqual([
        "Alpha",
        "Beta",
        "Gamma",
      ]);
    });

    it("falls back to splitting legacy [Source: ...] blocks without itemLengths", () => {
      const legacy =
        "[Source: Intercom | Author: a | Segment: default]\nLine 1\n\nLine 2\n\n[Source: Slack | Author: b | Segment: default]\nOther";
      const items = splitFeedbackItems(legacy);
      expect(items).toHaveLength(2);
      expect(items[0]).toContain("Line 1\n\nLine 2");
      expect(items[1]).toContain("Other");
    });

    it("measures multi-byte UTF-8 byte lengths accurately", () => {
      expect(utf8ByteLength("é".repeat(60))).toBe(120);
    });
  });
});
