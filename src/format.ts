import type { TranscriptSegment } from "./client.js";

export const DEFAULT_MAX_CHARS = 60_000;
export const MAX_MAX_CHARS = 200_000;

export interface TextSlice {
  content: string;
  /** Length of the whole text. */
  total: number;
  /** Offset to pass back for the next part, or null when everything was returned. */
  nextOffset: number | null;
}

/** A slice of at most `maxChars`, cut at a line break when one is close to the end. */
export function sliceText(text: string, offset: number, maxChars: number): TextSlice {
  const total = text.length;
  const start = Math.min(Math.max(0, offset), total);
  let end = Math.min(start + maxChars, total);
  if (end < total) {
    const lineBreak = text.lastIndexOf("\n", end);
    if (lineBreak > start + maxChars * 0.8) end = lineBreak + 1;
  }
  return { content: text.slice(start, end), total, nextOffset: end < total ? end : null };
}

export interface SegmentSlice {
  segments: TranscriptSegment[];
  total: number;
  /** Segment index to pass back as `offset`, or null when everything was returned. */
  nextOffset: number | null;
}

/** Segments from index `offset`, as many as fit in about `maxChars` of JSON (at least one). */
export function sliceSegments(segments: TranscriptSegment[], offset: number, maxChars: number): SegmentSlice {
  const total = segments.length;
  const start = Math.min(Math.max(0, offset), total);
  let used = 0;
  let end = start;
  while (end < total) {
    used += JSON.stringify(segments[end]).length + 1;
    if (used > maxChars && end > start) break;
    end++;
  }
  return { segments: segments.slice(start, end), total, nextOffset: end < total ? end : null };
}

/** `m:ss`, or `h:mm:ss` from one hour up. */
export function formatClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Plain text from segments, used only when the API answers JSON where text was asked. */
export function segmentsToText(segments: TranscriptSegment[], timestamps: boolean): string {
  return segments
    .map((s) => (timestamps && typeof s.start === "number" ? `[${formatClock(s.start)}] ${s.text}` : s.text))
    .join("\n");
}
