import { describe, expect, it } from "vitest";
import { scrubFeedbackInput } from "../deduper";
import {
  quarantineUnverifiedSignals,
  verifySignalUnits,
  type UnverifiedSignalCandidate,
} from "../verifier";

function makeCandidate(
  overrides: Partial<UnverifiedSignalCandidate>
): UnverifiedSignalCandidate {
  return {
    id: "S-01",
    verbatimQuote: "Invite links break on SSO workspaces.",
    authorId: "alice@acme.com",
    segment: "enterprise",
    sourceLabel: "Intercom",
    type: "blocker",
    sentiment: "blocked",
    capabilityRelation: "bug_in_existing_flow",
    mappedModules: ["src/app/api/invites/route.ts"],
    ...overrides,
  };
}

describe("verifier.ts — Stage 1 Exact-Span Verbatim Verification & Quarantine", () => {
  it("computes exact sourceOffset deterministically and ignores bogus LLM-supplied offsets", () => {
    const buffer =
      "First report: Invite links break on SSO workspaces. Second report: Export CSV crashes.";

    const candidates: UnverifiedSignalCandidate[] = [
      makeCandidate({
        id: "S-01",
        verbatimQuote: "Invite links break on SSO workspaces.",
        sourceOffset: [999, 1020], // Bogus LLM offset must NEVER be trusted
        verified: false,
      }),
      makeCandidate({
        id: "S-02",
        verbatimQuote: "Export CSV crashes.",
        sourceOffset: [0, 5], // Bogus LLM offset
      }),
    ];

    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      candidates,
      buffer
    );

    expect(failedSignalIds).toEqual([]);
    expect(verifiedSignals).toHaveLength(2);

    for (const sig of verifiedSignals) {
      expect(sig.verified).toBe(true);
      const [start, end] = sig.sourceOffset;
      expect(start).toBeGreaterThanOrEqual(0);
      expect(buffer.slice(start, end)).toBe(sig.verbatimQuote);
    }

    expect(verifiedSignals[0].sourceOffset).toEqual([14, 51]);
    expect(verifiedSignals[1].sourceOffset).toEqual([67, 86]);
  });

  it("matches smart quotes, typographic dashes, and multiline/collapsed whitespace back to exact UTF-16 slices", () => {
    const buffer =
      "Customer wrote: \u201CWe can\u2019t\n   export   links \u2014 it times out!\u201D after 5k rows.";

    const candidate = makeCandidate({
      id: "S-01",
      // LLM normalized straight quotes, hyphen, and single spaces
      verbatimQuote: `"We can't export links - it times out!"`,
    });

    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      [candidate],
      buffer
    );

    expect(failedSignalIds).toEqual([]);
    const sig = verifiedSignals[0];
    expect(sig.verified).toBe(true);

    const [start, end] = sig.sourceOffset;
    expect(buffer.slice(start, end)).toBe(sig.verbatimQuote);
    expect(sig.verbatimQuote).toBe(
      "\u201CWe can\u2019t\n   export   links \u2014 it times out!\u201D"
    );
  });

  it("resolves duplicate identical quotes appearing twice in the buffer to distinct non-overlapping spans", () => {
    const buffer =
      "User A: We need bulk link import.\nUser B: We need bulk link import.";

    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      [
        makeCandidate({ id: "S-01", verbatimQuote: "We need bulk link import." }),
        makeCandidate({ id: "S-02", verbatimQuote: "We need bulk link import." }),
      ],
      buffer
    );

    expect(failedSignalIds).toEqual([]);
    expect(verifiedSignals[0].sourceOffset).not.toEqual(
      verifiedSignals[1].sourceOffset
    );
    expect(
      buffer.slice(
        verifiedSignals[0].sourceOffset[0],
        verifiedSignals[0].sourceOffset[1]
      )
    ).toBe("We need bulk link import.");
    expect(
      buffer.slice(
        verifiedSignals[1].sourceOffset[0],
        verifiedSignals[1].sourceOffset[1]
      )
    ).toBe("We need bulk link import.");
  });

  it("maps verified spans back to rawOffset through scrubFeedbackInput offsetMap", () => {
    const raw = [
      "Ticket ID: 4412",
      "Hi team,",
      "Using sk-proj-secret1234567890abcdef12 caused webhook retries to drop silently.",
      "Best regards,",
      "Sam",
    ].join("\n");

    const scrubbed = scrubFeedbackInput({ rawText: raw });
    const quote = "caused webhook retries to drop silently.";

    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      [makeCandidate({ id: "S-01", verbatimQuote: quote })],
      scrubbed.scrubbedBuffer,
      scrubbed.offsetMap
    );

    expect(failedSignalIds).toEqual([]);
    const sig = verifiedSignals[0];
    expect(sig.verified).toBe(true);
    expect(sig.rawOffset).toBeDefined();
    const [rawStart, rawEnd] = sig.rawOffset!;
    expect(scrubbed.rawInputTruncated.slice(rawStart, rawEnd)).toBe(quote);
  });

  it("marks hallucinated or blank quotes as unverified and quarantines them cleanly", () => {
    const buffer = "Only real feedback is that dark mode flickers on Safari.";

    const { verifiedSignals, failedSignalIds } = verifySignalUnits(
      [
        makeCandidate({
          id: "S-01",
          verbatimQuote: "dark mode flickers on Safari.",
        }),
        makeCandidate({
          id: "S-02",
          verbatimQuote: "Completely hallucinated quote never written by any user",
          verified: true, // Must be overridden to false
        }),
        makeCandidate({
          id: "S-03",
          verbatimQuote: "   ",
        }),
      ],
      buffer
    );

    expect(failedSignalIds).toEqual(["S-02", "S-03"]);
    expect(verifiedSignals[0].verified).toBe(true);
    expect(verifiedSignals[1].verified).toBe(false);
    expect(verifiedSignals[1].sourceOffset).toEqual([-1, -1]);
    expect(verifiedSignals[2].verified).toBe(false);

    const quarantined = quarantineUnverifiedSignals(verifiedSignals);
    expect(quarantined[0].quarantineReason).toBeUndefined();
    expect(quarantined[1].quarantineReason).toBe(
      "Failed exact-span verbatim verification after repair retry"
    );
    expect(quarantined[2].quarantineReason).toBe(
      "Failed exact-span verbatim verification after repair retry"
    );
    // Non-mutating check
    expect(verifiedSignals[1].quarantineReason).toBeUndefined();
  });
});
