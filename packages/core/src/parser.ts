/**
 * Marker parser: finds TODO/FIXME/HACK/XXX/BUG/NOTE markers in source text,
 * extracts @owner, #ticket and !priority annotations, and collects
 * multi-line continuation blocks.
 *
 * Pure function over a string — no filesystem or git access here.
 */

import { DEFAULT_MARKER_KINDS, type Marker, type MarkerKind } from "./types.js";

export interface ParseOptions {
  /** Marker kinds to look for. Defaults to TODO/FIXME/HACK/XXX/BUG/NOTE. */
  kinds?: readonly MarkerKind[];
  /** Maximum number of continuation lines captured per marker. Default 10. */
  maxContinuationLines?: number;
}

/** Characters that may legally precede a marker keyword for it to count. */
const COMMENT_PRECEDERS = new Set(["/", "*", "#", ";", "%", "<", ">", "-", "!", "?"]);

/** Comment prefixes recognized when scanning for continuation lines. */
const GENERIC_COMMENT_PREFIXES = ["//", "/*", "*", "#", "--", ";", "%", "<!--"];

/**
 * A line that itself contains a marker keyword starts a NEW marker, so it can
 * never be swallowed as a continuation line of the marker above it.
 */
function containsMarkerKeyword(line: string, kinds: readonly MarkerKind[]): boolean {
  const re = buildMarkerRegex(kinds);
  re.lastIndex = 0;
  return re.test(line);
}

const NAMED_PRIORITY: Record<string, number> = {
  urgent: 1,
  high: 1,
  medium: 2,
  normal: 2,
  low: 3,
};

function buildMarkerRegex(kinds: readonly MarkerKind[]): RegExp {
  const alts = kinds.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  // The marker must be preceded by a comment-ish character (or start of line),
  // so bare identifiers like `const x = TODO` are not matched.
  return new RegExp(`(?:^|(?<=[\\s/*#;:%<>-]))(${alts})\\b`, "g");
}

/** Extract the comment prefix that precedes a marker on its line. */
function commentPrefixBefore(line: string, markerIndex: number): string {
  const before = line.slice(0, markerIndex).trimEnd();
  // A trailing "*" means we are inside a block comment (either "/*" or a bare
  // " * " continuation line), so treat it as block-comment style. This check
  // must run before the generic loop, which would otherwise match bare "*".
  if (before.endsWith("*")) return "/*";
  for (const prefix of GENERIC_COMMENT_PREFIXES) {
    if (prefix === "*" || prefix === "/*") continue;
    if (before.endsWith(prefix)) return prefix;
  }
  return "";
}

/** Does a candidate continuation line belong to the marker's comment block? */
function isContinuationLine(line: string, prefix: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return false;
  if (prefix === "/*") {
    // Block comments continue with "*" lines; the closing "*/" ends the block.
    if (trimmed.startsWith("*/")) return false;
    return trimmed.startsWith("*") || trimmed.startsWith("/*");
  }
  if (prefix.length > 0) return trimmed.startsWith(prefix);
  // No prefix detected on the marker line: accept any generic comment line,
  // but never a block-comment terminator.
  if (trimmed.startsWith("*/")) return false;
  return GENERIC_COMMENT_PREFIXES.some((p) => trimmed.startsWith(p));
}

function extractOwner(text: string): string | undefined {
  const m = /@([\w][\w.-]*)/.exec(text);
  return m?.[1];
}

function extractTickets(text: string): string[] {
  const re = /#([A-Za-z][\w-]*-\d+|\d+)\b/g;
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const ticket = m[1]!;
    if (!out.includes(ticket)) out.push(ticket);
  }
  return out;
}

function extractPriority(text: string): number | undefined {
  const m = /!([1-5]|urgent|high|medium|normal|low)\b/i.exec(text);
  if (!m) return undefined;
  const token = m[1]!.toLowerCase();
  if (/^[1-5]$/.test(token)) return Number(token);
  return NAMED_PRIORITY[token];
}

/**
 * Parse all markers out of a file's content.
 *
 * @param file    Repository-relative path stored on each Marker.
 * @param content Full file content.
 * @param opts    Parser options (kinds, continuation cap).
 */
export function parseMarkers(file: string, content: string, opts: ParseOptions = {}): Marker[] {
  const kinds = opts.kinds && opts.kinds.length > 0 ? opts.kinds : DEFAULT_MARKER_KINDS;
  const maxCont = opts.maxContinuationLines ?? 10;
  const re = buildMarkerRegex(kinds);
  const lines = content.split(/\r?\n/);
  const markers: Marker[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(line)) !== null) {
      const kind = m[1] as MarkerKind;
      const markerStart = m.index;
      // Require a comment-ish character (or start of line) before the keyword.
      let j = markerStart - 1;
      while (j >= 0 && /\s/.test(line[j]!)) j--;
      if (j >= 0 && !COMMENT_PRECEDERS.has(line[j]!)) continue;

      const afterKeyword = line.slice(re.lastIndex).replace(/^[ \t]*:[ \t]?/, "");
      const prefix = commentPrefixBefore(line, markerStart);

      // Collect continuation lines below the marker line. A line that itself
      // contains a marker keyword always starts a new marker instead.
      const continuation: string[] = [];
      for (let k = i + 1; k < lines.length && continuation.length < maxCont; k++) {
        if (containsMarkerKeyword(lines[k]!, kinds)) break;
        if (!isContinuationLine(lines[k]!, prefix)) break;
        continuation.push(lines[k]!.trim());
      }

      const text = [afterKeyword.trim(), ...continuation].filter((s) => s.length > 0).join("\n");
      markers.push({
        kind,
        file,
        line: i + 1,
        column: markerStart + 1,
        text,
        comment: afterKeyword.trim(),
        owner: extractOwner(text),
        tickets: extractTickets(text),
        priority: extractPriority(text),
        continuation,
      });
    }
  }

  return markers;
}