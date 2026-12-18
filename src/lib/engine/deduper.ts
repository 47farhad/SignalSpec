/**
 * Stage 1 Deterministic Feedback Ingestion, Noise Scrubbing, Secret Redaction,
 * Offset Mapping & Author/Text-Similarity Deduplication.
 *
 * Strictly isomorphic (browser + server safe): ZERO `node:*` imports.
 */

import { STAGE_1_LIMITS } from "../constants";
import type {
  DeduplicationResult,
  ScrubResult,
  ScrubbedOffsetSegment,
  SignalSegment,
  SignalUnit,
  StructuredFeedbackRow,
} from "../../types/signalspec";

// ============================================================================
// 1. Payload Ceiling Error (413)
// ============================================================================

export class PayloadTooLargeError extends Error {
  readonly status = 413 as const;
  readonly code = "PAYLOAD_TOO_LARGE" as const;
  readonly byteLength: number;
  readonly maxBytes: number;

  constructor(
    byteLength: number,
    maxBytes: number = STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES
  ) {
    super(
      `Feedback payload (${byteLength} bytes) exceeds maximum allowed limit of ${maxBytes} bytes (${Math.round(
        maxBytes / 1024
      )} KB).`
    );
    this.name = "PayloadTooLargeError";
    this.byteLength = byteLength;
    this.maxBytes = maxBytes;
  }
}

// ============================================================================
// 2. Pure Synchronous UTF-8 SHA-256 (FIPS 180-4, Isomorphic)
// ============================================================================

function generateFirstPrimes(count: number): number[] {
  const primes: number[] = [];
  let candidate = 2;
  while (primes.length < count) {
    let isPrime = true;
    for (let i = 0; i < primes.length; i++) {
      const p = primes[i];
      if (p * p > candidate) break;
      if (candidate % p === 0) {
        isPrime = false;
        break;
      }
    }
    if (isPrime) primes.push(candidate);
    candidate++;
  }
  return primes;
}

const SHA256_PRIMES = generateFirstPrimes(64);
const SHA256_H0 = Uint32Array.from(
  SHA256_PRIMES.slice(0, 8),
  (p) => Math.floor((Math.sqrt(p) % 1) * 0x100000000) >>> 0
);
const SHA256_K = Uint32Array.from(
  SHA256_PRIMES,
  (p) => Math.floor((Math.cbrt(p) % 1) * 0x100000000) >>> 0
);

function rotr32(value: number, bits: number): number {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

/**
 * Pure TypeScript synchronous FIPS 180-4 SHA-256 hex digest over UTF-8 bytes.
 * Safe in both browser and Node.js runtimes without `node:crypto`.
 */
export function sha256HexSync(input: string): string {
  const bytes = new TextEncoder().encode(input);
  const byteLen = bytes.length;

  // Pad: original bytes + 0x80 + zeros + 8-byte big-endian bit length
  const paddedLen = Math.ceil((byteLen + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[byteLen] = 0x80;

  const view = new DataView(padded.buffer);
  const bitLenHi = Math.floor(byteLen / 0x20000000);
  const bitLenLo = (byteLen << 3) >>> 0;
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = SHA256_H0[0];
  let h1 = SHA256_H0[1];
  let h2 = SHA256_H0[2];
  let h3 = SHA256_H0[3];
  let h4 = SHA256_H0[4];
  let h5 = SHA256_H0[5];
  let h6 = SHA256_H0[6];
  let h7 = SHA256_H0[7];

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 =
        (rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>>
        0;
      const s1 =
        (rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((val) => val.toString(16).padStart(8, "0"))
    .join("");
}

// ============================================================================
// 3. RFC-4180 Quote/Newline-Aware Feedback CSV Parser
// ============================================================================

const TEXT_HEADERS = new Set([
  "text",
  "feedback",
  "body",
  "comment",
  "message",
  "content",
  "description",
  "quote",
  "details",
  "note",
  "issue",
]);

const AUTHOR_HEADERS = new Set([
  "author",
  "author_id",
  "authorid",
  "email",
  "user_email",
  "account",
  "account_id",
  "accountid",
  "user",
  "user_id",
  "userid",
  "customer",
  "customer_id",
  "sender",
  "from",
]);

const SEGMENT_HEADERS = new Set([
  "segment",
  "tier",
  "plan",
  "account_tier",
  "customer_tier",
  "plan_type",
]);

const SOURCE_HEADERS = new Set([
  "source",
  "channel",
  "source_label",
  "sourcelabel",
  "origin",
  "platform",
]);

function normalizeHeaderName(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function normalizeSegmentValue(raw: string | undefined): SignalSegment {
  if (!raw) return "default";
  const cleaned = raw.trim().toLowerCase();
  if (
    cleaned === "enterprise" ||
    cleaned === "ent" ||
    cleaned.startsWith("enterprise") ||
    /\benterprise\b/.test(cleaned)
  ) {
    return "enterprise";
  }
  return "default";
}

function parseRfc4180Rows(csvText: string): string[][] {
  const input = csvText.startsWith("\uFEFF") ? csvText.slice(1) : csvText;
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"' && currentField.length === 0) {
      inQuotes = true;
    } else if (ch === ",") {
      currentRow.push(currentField);
      currentField = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && input[i + 1] === "\n") {
        i++;
      }
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows.filter((row) => row.some((cell) => cell.trim().length > 0));
}

/**
 * RFC-4180 quote- and embedded-newline-aware CSV parser that auto-detects
 * feedback text, author/account, segment/tier, and source/channel columns.
 */
export function parseFeedbackCsv(csvText: string): StructuredFeedbackRow[] {
  if (!csvText || !csvText.trim()) return [];

  const parsedRows = parseRfc4180Rows(csvText);
  if (parsedRows.length === 0) return [];

  const headerRow = parsedRows[0].map(normalizeHeaderName);

  let textCol = headerRow.findIndex((h) => TEXT_HEADERS.has(h));
  const authorCol = headerRow.findIndex((h) => AUTHOR_HEADERS.has(h));
  const segmentCol = headerRow.findIndex((h) => SEGMENT_HEADERS.has(h));
  const sourceCol = headerRow.findIndex((h) => SOURCE_HEADERS.has(h));

  const hasRecognizedHeader =
    textCol !== -1 ||
    authorCol !== -1 ||
    segmentCol !== -1 ||
    sourceCol !== -1;

  const dataRows = hasRecognizedHeader ? parsedRows.slice(1) : parsedRows;
  if (dataRows.length === 0) return [];

  if (textCol === -1) {
    if (headerRow.length === 1) {
      textCol = 0;
    } else {
      // Pick the non-metadata column with the largest average text length
      const used = new Set(
        [authorCol, segmentCol, sourceCol].filter((idx) => idx !== -1)
      );
      let bestCol = 0;
      let bestAvg = -1;
      for (let col = 0; col < headerRow.length; col++) {
        if (used.has(col)) continue;
        const avg =
          dataRows.reduce((sum, r) => sum + (r[col]?.trim().length ?? 0), 0) /
          dataRows.length;
        if (avg > bestAvg) {
          bestAvg = avg;
          bestCol = col;
        }
      }
      textCol = bestCol;
    }
  }

  const result: StructuredFeedbackRow[] = [];

  for (const row of dataRows) {
    const text = (row[textCol] ?? "").trim();
    if (!text) continue;

    const rawAuthor = authorCol !== -1 ? (row[authorCol] ?? "").trim() : "";
    const rawSegment = segmentCol !== -1 ? row[segmentCol] : undefined;
    const rawSource = sourceCol !== -1 ? (row[sourceCol] ?? "").trim() : "";

    const item: StructuredFeedbackRow = {
      text,
      authorId: rawAuthor.length > 0 ? rawAuthor : null,
      segment: normalizeSegmentValue(rawSegment),
    };
    if (rawSource.length > 0) {
      item.sourceLabel = rawSource;
    }

    result.push(item);
  }

  return result;
}

// ============================================================================
// 4. Noise Scrubbing, Secret Redaction & Deterministic Offset Mapping
// ============================================================================

const SIGNATURE_DELIMITER_REGEX = /^--\s*$/;
const MOBILE_SIGNATURE_REGEX =
  /^(?:Sent from my (?:iPhone|iPad|Android|Galaxy|Pixel|Mobile|Outlook|Mail|BlackBerry).*|Get Outlook for (?:iOS|Android).*|Sent via .*)$/i;
const SIGNOFF_STANDALONE_REGEX =
  /^(?:Best(?:\s+regards)?|Kind\s+regards|Warm\s+regards|Regards|Cheers|Thanks(?:\s+(?:so\s+much|again|in\s+advance|a\s+lot))?|Thank\s+you(?:\s+(?:so\s+much|in\s+advance))?|Sincerely|Best\s+wishes|Warmly|Yours\s+truly)[,!.]*\s*$/i;
const SIGNOFF_INLINE_NAME_REGEX =
  /^(?:Thanks|Thank\s+you|Regards|Best(?:\s+regards)?|Kind\s+regards|Cheers),\s+[A-Z][a-zA-Z.'-]*(?:\s+[A-Z][a-zA-Z.'-]*){0,2}\s*$/;

const GREETING_STANDALONE_REGEX =
  /^(?:Hi|Hello|Hey|Dear)(?:\s+(?:team|support|there|everyone|folks|all|guys|sir|madam|[A-Z][a-zA-Z.'-]+))?[!,:;.]*\s*$/i;
const GREETING_LEADING_PREFIX_REGEX =
  /^(?:Hi|Hello|Hey)\s+(?:team|support|there|everyone|folks|all)[,!:;]\s+/i;

const TICKET_BOILERPLATE_REGEX =
  /^(?:Ticket\s*(?:ID|#)|Case\s*(?:ID|#)|Request\s*(?:ID|#)|Status|Priority|Assignee|Assigned\s+to|Created(?:\s+at)?|Updated(?:\s+at)?|Submitted(?:\s+at)?|Conversation\s*ID|Zendesk\s*ID|Intercom\s*ID|Replied\s*via|Subject|From|To|Cc|Bcc|Date|Sent)\s*:\s*.*$/i;

const LOW_SIGNAL_REPLY_REGEX =
  /^(?:\+1|👍|🙌|💯|same(?:\s+here)?|me\s+too|bump|following(?:\s+this)?|subscribing|subscribed|ditto|seconded|upvoted?|agreed|thanks|thank\s+you|thx|ty|ok(?:ay)?|got\s+it|sounds\s+good|makes\s+sense|ping|any\s+updates?\??|\?+)[!.\s]*$/i;

const ENTRY_BOUNDARY_REGEX = /^(?:\[Source:|---+|===+)\s*/;

interface LineToken {
  text: string;
  rawStart: number;
  rawEnd: number;
}

function splitLinesWithOffsets(raw: string): LineToken[] {
  const lines: LineToken[] = [];
  let cursor = 0;

  while (cursor < raw.length) {
    const start = cursor;
    while (cursor < raw.length && raw[cursor] !== "\n" && raw[cursor] !== "\r") {
      cursor++;
    }
    const end = cursor;
    lines.push({ text: raw.slice(start, end), rawStart: start, rawEnd: end });

    if (cursor < raw.length) {
      if (raw[cursor] === "\r" && raw[cursor + 1] === "\n") {
        cursor += 2;
      } else {
        cursor += 1;
      }
    }
  }

  return lines;
}

function looksLikeSignatureFollower(trimmed: string): boolean {
  if (!trimmed || ENTRY_BOUNDARY_REGEX.test(trimmed)) return false;
  if (trimmed.length > 64) return false;
  // Real prose sentences usually contain terminal punctuation or multiple clauses
  if (/[?!]/.test(trimmed)) return false;
  if (trimmed.split(/\s+/).length > 8) return false;
  return true;
}

interface RedactionMatch {
  start: number;
  end: number;
  replacement: string;
}

function redactLineWithSegments(
  lineText: string,
  lineRawStart: number
): {
  redactedText: string;
  segments: Array<{
    localStart: number;
    localEnd: number;
    rawStart: number;
    rawEnd: number;
  }>;
  redactedCount: number;
} {
  // Collect all non-overlapping matches across all redaction patterns
  const rawMatches: RedactionMatch[] = [];

  for (const rule of STAGE_1_LIMITS.SECRET_REDACTION_PATTERNS) {
    const flags = rule.pattern.flags.includes("g")
      ? rule.pattern.flags
      : `${rule.pattern.flags}g`;
    const rx = new RegExp(rule.pattern.source, flags);
    let m: RegExpExecArray | null;
    while ((m = rx.exec(lineText)) !== null) {
      if (m[0].length === 0) {
        rx.lastIndex++;
        continue;
      }
      rawMatches.push({
        start: m.index,
        end: m.index + m[0].length,
        replacement: rule.replacement,
      });
    }
  }

  if (rawMatches.length === 0) {
    return {
      redactedText: lineText,
      segments:
        lineText.length > 0
          ? [
              {
                localStart: 0,
                localEnd: lineText.length,
                rawStart: lineRawStart,
                rawEnd: lineRawStart + lineText.length,
              },
            ]
          : [],
      redactedCount: 0,
    };
  }

  // Sort by start asc, longer match first
  rawMatches.sort((a, b) => a.start - b.start || b.end - a.end);

  const selected: RedactionMatch[] = [];
  let lastEnd = 0;
  for (const match of rawMatches) {
    if (match.start >= lastEnd) {
      selected.push(match);
      lastEnd = match.end;
    }
  }

  let out = "";
  const segments: Array<{
    localStart: number;
    localEnd: number;
    rawStart: number;
    rawEnd: number;
  }> = [];
  let cursor = 0;

  for (const match of selected) {
    if (match.start > cursor) {
      const chunk = lineText.slice(cursor, match.start);
      const localStart = out.length;
      out += chunk;
      segments.push({
        localStart,
        localEnd: out.length,
        rawStart: lineRawStart + cursor,
        rawEnd: lineRawStart + match.start,
      });
    }

    const repStart = out.length;
    out += match.replacement;
    segments.push({
      localStart: repStart,
      localEnd: out.length,
      rawStart: lineRawStart + match.start,
      rawEnd: lineRawStart + match.end,
    });
    cursor = match.end;
  }

  if (cursor < lineText.length) {
    const tail = lineText.slice(cursor);
    const localStart = out.length;
    out += tail;
    segments.push({
      localStart,
      localEnd: out.length,
      rawStart: lineRawStart + cursor,
      rawEnd: lineRawStart + lineText.length,
    });
  }

  return {
    redactedText: out,
    segments,
    redactedCount: selected.length,
  };
}

/** Canonical separator between accumulated feedback items in `rawInputTruncated`. */
export const CORPUS_ITEM_SEPARATOR = "\n\n" as const;

const UTF8_ENCODER = new TextEncoder();

/** Returns the exact UTF-8 byte length of a string (browser + server safe). */
export function utf8ByteLength(text: string): number {
  return UTF8_ENCODER.encode(text).byteLength;
}

function formatStructuredRow(
  row: StructuredFeedbackRow,
  defaultSourceLabel: string
): string {
  const source = (row.sourceLabel || defaultSourceLabel || "Feedback").trim();
  const author = row.authorId?.trim() || "unknown";
  const segment: SignalSegment = row.segment ?? "default";
  const header = `[Source: ${source} | Author: ${author} | Segment: ${segment}]`;
  return `${header}\n${row.text}`;
}

/** Formats structured feedback rows (CSV or inbox) into canonical corpus text blocks. */
export function formatStructuredRows(
  rows: readonly StructuredFeedbackRow[],
  defaultSourceLabel: string
): string {
  return rows
    .map((row) => formatStructuredRow(row, defaultSourceLabel))
    .join(CORPUS_ITEM_SEPARATOR);
}

/**
 * Splits raw feedback text into individual items ordered oldest-first.
 *
 * When valid `itemLengths` (UTF-16 code-unit lengths of items joined by `"\n\n"`)
 * are supplied from a stored `SignalRunDoc`, slices exact boundaries so items
 * containing embedded blank lines are never split mid-item.
 */
export function splitFeedbackItems(
  rawText: string,
  itemLengths?: readonly number[]
): string[] {
  if (!rawText) return [];

  if (itemLengths && itemLengths.length > 0) {
    const sepLen = CORPUS_ITEM_SEPARATOR.length;
    const expectedLen =
      itemLengths.reduce((sum, n) => sum + n, 0) +
      sepLen * (itemLengths.length - 1);
    if (
      expectedLen === rawText.length &&
      itemLengths.every((n) => Number.isInteger(n) && n >= 0)
    ) {
      const items: string[] = [];
      let cursor = 0;
      let valid = true;
      for (let i = 0; i < itemLengths.length; i++) {
        const len = itemLengths[i];
        items.push(rawText.slice(cursor, cursor + len));
        cursor += len;
        if (i < itemLengths.length - 1) {
          if (rawText.slice(cursor, cursor + sepLen) !== CORPUS_ITEM_SEPARATOR) {
            valid = false;
            break;
          }
          cursor += sepLen;
        }
      }
      if (valid) {
        return items.filter((item) => item.trim().length > 0);
      }
    }
  }

  const trimmedStart = rawText.trimStart();
  if (/^\[Source: /.test(trimmedStart)) {
    return trimmedStart
      .split(/(?:\r?\n[ \t]*\r?\n)+(?=\[Source: )/)
      .map((block) => block.trim())
      .filter((block) => block.length > 0);
  }

  return rawText
    .split(/(?:\r?\n[ \t]*\r?\n)+/)
    .map((block) => block.trim())
    .filter((block) => block.length > 0);
}

/**
 * Deterministically validates payload size (<= 150 KB), strips low-signal noise,
 * redacts credentials BEFORE LLM transmission, computes `scrubbedInputHash`,
 * and builds an exact `offsetMap` back to `rawInputTruncated`.
 */
export function scrubFeedbackInput(params: {
  rawText?: string;
  rows?: StructuredFeedbackRow[];
  defaultSourceLabel?: string;
}): ScrubResult {
  const rawSource =
    params.rows && params.rows.length > 0
      ? formatStructuredRows(
          params.rows,
          params.defaultSourceLabel ?? "CSV Upload"
        )
      : (params.rawText ?? "");

  const byteLength = new TextEncoder().encode(rawSource).byteLength;
  if (byteLength > STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES) {
    throw new PayloadTooLargeError(byteLength, STAGE_1_LIMITS.MAX_RAW_INPUT_BYTES);
  }

  const lines = splitLinesWithOffsets(rawSource);
  let redactedSecretsCount = 0;
  let strippedNoiseLinesCount = 0;

  let scrubbedBuffer = "";
  const offsetMap: ScrubbedOffsetSegment[] = [];

  let inSignatureBlock = false;
  let signatureLinesRemaining = 0;
  let consecutiveBlankLines = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.text.trim();

    // Blank line terminates any active signature block
    if (trimmed.length === 0) {
      inSignatureBlock = false;
      signatureLinesRemaining = 0;
      if (scrubbedBuffer.length > 0 && consecutiveBlankLines === 0) {
        scrubbedBuffer += "\n";
        consecutiveBlankLines = 1;
      }
      continue;
    }

    // Entry boundaries reset signature block tracking
    if (ENTRY_BOUNDARY_REGEX.test(trimmed)) {
      inSignatureBlock = false;
      signatureLinesRemaining = 0;
    }

    if (inSignatureBlock) {
      if (signatureLinesRemaining > 0 && looksLikeSignatureFollower(trimmed)) {
        strippedNoiseLinesCount++;
        signatureLinesRemaining--;
        continue;
      }
      inSignatureBlock = false;
      signatureLinesRemaining = 0;
    }

    // 1. Email signature delimiter ("-- " or "--")
    if (SIGNATURE_DELIMITER_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      inSignatureBlock = true;
      signatureLinesRemaining = 6;
      continue;
    }

    // 2. Mobile / mail client signature line
    if (MOBILE_SIGNATURE_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      continue;
    }

    // 3. Standalone sign-off ("Best regards,", "Thanks,")
    if (SIGNOFF_STANDALONE_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      inSignatureBlock = true;
      signatureLinesRemaining = 3;
      continue;
    }

    // 4. Inline sign-off with name ("Thanks, Sarah")
    if (SIGNOFF_INLINE_NAME_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      continue;
    }

    // 5. Standalone support greeting ("Hi team,", "Hello support,")
    if (GREETING_STANDALONE_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      continue;
    }

    // 6. Ticket metadata boilerplate
    if (TICKET_BOILERPLATE_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      continue;
    }

    // 7. Standalone low-signal replies ("+1", "bump", "Thanks!", "following", "me too")
    if (LOW_SIGNAL_REPLY_REGEX.test(trimmed)) {
      strippedNoiseLinesCount++;
      continue;
    }

    // Strip leading greeting prefix on an otherwise substantive line while preserving rawStart
    let workingText = line.text;
    let workingRawStart = line.rawStart;
    const leadingWhitespaceLen = workingText.length - workingText.trimStart().length;
    const withoutLeadSpace = workingText.slice(leadingWhitespaceLen);
    const greetingPrefixMatch = GREETING_LEADING_PREFIX_REGEX.exec(withoutLeadSpace);
    if (greetingPrefixMatch) {
      const stripLen = leadingWhitespaceLen + greetingPrefixMatch[0].length;
      workingText = workingText.slice(stripLen);
      workingRawStart += stripLen;
      strippedNoiseLinesCount++;
    }

    if (workingText.trim().length === 0) {
      continue;
    }

    // Redact secrets BEFORE building scrubbedBuffer
    const { redactedText, segments, redactedCount } = redactLineWithSegments(
      workingText,
      workingRawStart
    );
    redactedSecretsCount += redactedCount;

    if (scrubbedBuffer.length > 0 && !scrubbedBuffer.endsWith("\n")) {
      scrubbedBuffer += "\n";
    } else if (consecutiveBlankLines > 0 && scrubbedBuffer.length > 0) {
      // Preserve single blank separator line between paragraphs
      if (!scrubbedBuffer.endsWith("\n\n")) {
        scrubbedBuffer += "\n";
      }
    }

    const baseScrubbedOffset = scrubbedBuffer.length;
    scrubbedBuffer += redactedText;
    consecutiveBlankLines = 0;

    for (const seg of segments) {
      offsetMap.push({
        scrubbedStart: baseScrubbedOffset + seg.localStart,
        scrubbedEnd: baseScrubbedOffset + seg.localEnd,
        rawStart: seg.rawStart,
        rawEnd: seg.rawEnd,
      });
    }
  }

  // Trim any trailing newline from scrubbedBuffer (offsetMap stays valid since trailing \n isn't in segments)
  scrubbedBuffer = scrubbedBuffer.replace(/\n+$/, "");

  const scrubbedInputHash = sha256HexSync(scrubbedBuffer);

  return {
    rawInputTruncated: rawSource,
    scrubbedBuffer,
    scrubbedInputHash,
    offsetMap,
    redactedSecretsCount,
    strippedNoiseLinesCount,
  };
}

/**
 * Maps a `[start, end]` UTF-16 span in `scrubbedBuffer` back to its corresponding
 * `[rawStart, rawEnd]` span inside `rawInputTruncated` using `offsetMap`.
 */
export function mapScrubbedSpanToRaw(
  span: [number, number],
  offsetMap: ScrubbedOffsetSegment[]
): [number, number] {
  const [start, end] = span;
  if (start < 0 || end < start || offsetMap.length === 0) {
    return [-1, -1];
  }

  const mapPoint = (pos: number, isEnd: boolean): number => {
    for (let i = 0; i < offsetMap.length; i++) {
      const seg = offsetMap[i];
      const segScrubLen = seg.scrubbedEnd - seg.scrubbedStart;
      const segRawLen = seg.rawEnd - seg.rawStart;

      if (!isEnd) {
        if (pos >= seg.scrubbedStart && pos < seg.scrubbedEnd) {
          if (segScrubLen === segRawLen) {
            return seg.rawStart + (pos - seg.scrubbedStart);
          }
          return seg.rawStart;
        }
        if (pos < seg.scrubbedStart) {
          // Position falls in a gap before this segment; snap forward to segment start
          return seg.rawStart;
        }
      } else {
        if (pos > seg.scrubbedStart && pos <= seg.scrubbedEnd) {
          if (segScrubLen === segRawLen) {
            return seg.rawStart + (pos - seg.scrubbedStart);
          }
          return seg.rawEnd;
        }
        if (pos <= seg.scrubbedStart) {
          // Position falls in a gap; snap backward to previous segment end if available
          return i > 0 ? offsetMap[i - 1].rawEnd : seg.rawStart;
        }
      }
    }

    const last = offsetMap[offsetMap.length - 1];
    return last.rawEnd;
  };

  if (start === end) {
    const rawPos = mapPoint(start, false);
    return [rawPos, rawPos];
  }

  const rawStart = mapPoint(start, false);
  const rawEnd = mapPoint(end, true);
  return rawStart <= rawEnd ? [rawStart, rawEnd] : [rawStart, rawStart];
}

// ============================================================================
// 5. Token-Jaccard Similarity & Deterministic Signal Deduplication
// ============================================================================

function tokenizeForJaccard(text: string): Set<string> {
  const normalized = text
    .toLowerCase()
    .replace(/[‘’ʼ‛′]/g, "'")
    .replace(/[“”„‟″]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

  if (!normalized) return new Set();
  return new Set(normalized.split(/\s+/));
}

/**
 * Computes deterministic token-level Jaccard similarity in `[0, 1]`.
 */
export function tokenJaccardSimilarity(a: string, b: string): number {
  const setA = tokenizeForJaccard(a);
  const setB = tokenizeForJaccard(b);

  if (setA.size === 0 || setB.size === 0) return 0;

  let intersection = 0;
  const [smaller, larger] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  for (const token of smaller) {
    if (larger.has(token)) {
      intersection++;
    }
  }

  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function normalizeAuthorKey(authorId: string | null | undefined): string | null {
  if (!authorId) return null;
  const trimmed = authorId.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Deterministically flags near-duplicate signals (`duplicateOfId`) using
 * token-Jaccard similarity (>= 0.82) within the same `authorId` OR across
 * authorless signals (`authorId === null`), while preserving distinct authors.
 */
export function deduplicateSignals(signals: SignalUnit[]): DeduplicationResult {
  const authorDedupVerified = signals.some(
    (s) => normalizeAuthorKey(s.authorId) !== null
  );

  const canonicalPool: Array<{ signal: SignalUnit; authorKey: string | null }> = [];
  let dedupedPairsCount = 0;

  const resultSignals: SignalUnit[] = signals.map((rawSignal) => {
    const signal: SignalUnit = { ...rawSignal, duplicateOfId: null };
    const authorKey = normalizeAuthorKey(signal.authorId);

    // Search earlier canonical signals for near-identical quote
    for (const entry of canonicalPool) {
      // Never let an unverified signal absorb a verified signal
      if (signal.verified && !entry.signal.verified) continue;

      // Only deduplicate within the same authorId OR across authorless signals
      const eligiblePair =
        (authorKey === null && entry.authorKey === null) ||
        (authorKey !== null && entry.authorKey === authorKey);

      if (!eligiblePair) continue;

      const similarity = tokenJaccardSimilarity(
        entry.signal.verbatimQuote,
        signal.verbatimQuote
      );
      if (similarity >= STAGE_1_LIMITS.JACCARD_SIMILARITY_THRESHOLD) {
        signal.duplicateOfId = entry.signal.id;
        dedupedPairsCount++;
        break;
      }
    }

    if (!signal.duplicateOfId) {
      canonicalPool.push({ signal, authorKey });
    }

    return signal;
  });

  const uniqueAuthors = new Set<string>();
  let anonymousUniqueCount = 0;

  for (const signal of resultSignals) {
    const isExcluded = signal.userOverrides?.excluded ?? signal.excluded ?? false;
    if (!signal.verified || isExcluded || signal.duplicateOfId) continue;

    const authorKey = normalizeAuthorKey(signal.authorId);
    if (authorKey !== null) {
      uniqueAuthors.add(authorKey);
    } else {
      anonymousUniqueCount++;
    }
  }

  return {
    signals: resultSignals,
    authorDedupVerified,
    uniqueAccountCount: uniqueAuthors.size + anonymousUniqueCount,
    dedupedPairsCount,
  };
}
