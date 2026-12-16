/**
 * Stage 1 Exact-Span Verbatim Verification & Quarantine Engine.
 *
 * Guarantees that every verified `SignalUnit` carries a deterministically
 * computed `sourceOffset: [start, end]` where
 * `scrubbedBuffer.slice(start, end) === signal.verbatimQuote`.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import { mapScrubbedSpanToRaw } from "./deduper";
import type { ScrubbedOffsetSegment, SignalUnit } from "../../types/signalspec";

export type UnverifiedSignalCandidate = Omit<
  SignalUnit,
  "sourceOffset" | "verified"
> & {
  sourceOffset?: [number, number];
  verified?: boolean;
};

interface NormalizedTextWithMap {
  normalized: string;
  /** Original UTF-16 start index in source text for each normalized character. */
  origStart: number[];
  /** Original UTF-16 exclusive end index in source text for each normalized character. */
  origEnd: number[];
}

function normalizeChar(ch: string): string {
  switch (ch) {
    case "\u2018": // ‘
    case "\u2019": // ’
    case "\u02BC": // ʼ
    case "\u201B": // ‛
    case "\u2032": // ′
      return "'";
    case "\u201C": // “
    case "\u201D": // ”
    case "\u201E": // „
    case "\u201F": // ‟
    case "\u2033": // ″
      return '"';
    case "\u2013": // –
    case "\u2014": // —
    case "\u2212": // −
    case "\u2012": // ‒
    case "\u2015": // ―
      return "-";
    default:
      return ch;
  }
}

function isWhitespaceChar(ch: string): boolean {
  return /\s/.test(ch);
}

/**
 * Normalizes smart quotes, typographic dashes, and collapsed whitespace runs
 * while keeping an exact UTF-16 index table back to the source string.
 */
function buildNormalizedIndex(source: string): NormalizedTextWithMap {
  const chars: string[] = [];
  const origStart: number[] = [];
  const origEnd: number[] = [];

  let i = 0;
  while (i < source.length) {
    if (isWhitespaceChar(source[i])) {
      const wsStart = i;
      while (i < source.length && isWhitespaceChar(source[i])) {
        i++;
      }
      chars.push(" ");
      origStart.push(wsStart);
      origEnd.push(i);
    } else {
      chars.push(normalizeChar(source[i]));
      origStart.push(i);
      origEnd.push(i + 1);
      i++;
    }
  }

  return {
    normalized: chars.join(""),
    origStart,
    origEnd,
  };
}

function normalizeQuoteForSearch(quote: string): string {
  return buildNormalizedIndex(quote.trim()).normalized;
}

function spansOverlap(a: [number, number], b: [number, number]): boolean {
  return a[0] < b[1] && b[0] < a[1];
}

function pickBestOccurrence(
  occurrences: Array<[number, number]>,
  usedSpans: Array<[number, number]>
): [number, number] | null {
  if (occurrences.length === 0) return null;
  for (const occ of occurrences) {
    if (!usedSpans.some((used) => spansOverlap(used, occ))) {
      return occ;
    }
  }
  return occurrences[0];
}

function findAllExactOccurrences(
  haystack: string,
  needle: string
): Array<[number, number]> {
  if (!needle) return [];
  const spans: Array<[number, number]> = [];
  let fromIndex = 0;

  while (fromIndex <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, fromIndex);
    if (idx === -1) break;
    spans.push([idx, idx + needle.length]);
    fromIndex = idx + 1;
  }

  return spans;
}

function findAllNormalizedOccurrences(
  normIndex: NormalizedTextWithMap,
  normalizedNeedle: string
): Array<[number, number]> {
  if (!normalizedNeedle) return [];
  const spans: Array<[number, number]> = [];
  let fromIndex = 0;
  const hay = normIndex.normalized;

  while (fromIndex <= hay.length - normalizedNeedle.length) {
    const idx = hay.indexOf(normalizedNeedle, fromIndex);
    if (idx === -1) break;
    const origStart = normIndex.origStart[idx];
    const origEnd = normIndex.origEnd[idx + normalizedNeedle.length - 1];
    spans.push([origStart, origEnd]);
    fromIndex = idx + 1;
  }

  return spans;
}

/**
 * Deterministically verifies candidate `SignalUnit` quotes against `scrubbedBuffer`.
 *
 * NEVER trusts LLM-supplied `sourceOffset` or `verified` fields.
 * Resolves exact matches first, then deterministic whitespace + smart-quote/dash
 * normalized matches using an exact UTF-16 index table.
 */
export function verifySignalUnits(
  candidates: UnverifiedSignalCandidate[],
  scrubbedBuffer: string,
  offsetMap?: ScrubbedOffsetSegment[]
): { verifiedSignals: SignalUnit[]; failedSignalIds: string[] } {
  const normIndex = buildNormalizedIndex(scrubbedBuffer);
  const usedSpans: Array<[number, number]> = [];
  const failedSignalIds: string[] = [];

  const verifiedSignals: SignalUnit[] = candidates.map((candidate) => {
    const rawQuote = candidate.verbatimQuote ?? "";

    if (rawQuote.trim().length === 0) {
      failedSignalIds.push(candidate.id);
      return {
        ...candidate,
        sourceOffset: [-1, -1] as [number, number],
        verified: false,
      };
    }

    // Step 1: Exact substring match in scrubbedBuffer
    const exactOccurrences = findAllExactOccurrences(scrubbedBuffer, rawQuote);
    let matchedSpan = pickBestOccurrence(exactOccurrences, usedSpans);

    // Step 2: Deterministic whitespace + smart-quote/dash normalized match
    if (!matchedSpan) {
      const normalizedNeedle = normalizeQuoteForSearch(rawQuote);
      const normOccurrences = findAllNormalizedOccurrences(
        normIndex,
        normalizedNeedle
      );
      matchedSpan = pickBestOccurrence(normOccurrences, usedSpans);
    }

    // Step 3: Matched — lock canonical slice and deterministic offsets
    if (matchedSpan) {
      const [start, end] = matchedSpan;
      usedSpans.push(matchedSpan);
      const canonicalQuote = scrubbedBuffer.slice(start, end);
      const rawOffset = offsetMap
        ? mapScrubbedSpanToRaw([start, end], offsetMap)
        : candidate.rawOffset;

      const verifiedSignal: SignalUnit = {
        ...candidate,
        verbatimQuote: canonicalQuote,
        sourceOffset: [start, end],
        verified: true,
      };
      if (rawOffset) {
        verifiedSignal.rawOffset = rawOffset;
      }
      return verifiedSignal;
    }

    // Step 4: Unmatched — mark unverified for repair retry or quarantine
    failedSignalIds.push(candidate.id);
    return {
      ...candidate,
      sourceOffset: [-1, -1] as [number, number],
      verified: false,
    };
  });

  return { verifiedSignals, failedSignalIds };
}

/**
 * Stamps any unverified signals (`verified === false`) with a `quarantineReason`
 * without mutating the input array.
 */
export function quarantineUnverifiedSignals(
  signals: SignalUnit[],
  reason = "Failed exact-span verbatim verification after repair retry"
): SignalUnit[] {
  return signals.map((signal) => {
    if (signal.verified) return { ...signal };
    return {
      ...signal,
      quarantineReason: reason,
    };
  });
}
