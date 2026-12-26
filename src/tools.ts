import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { ApiClient, TranscriptResponse, TranscriptResult } from "./client.js";
import { ApiError, formatError, localError } from "./errors.js";
import { DEFAULT_MAX_CHARS, MAX_MAX_CHARS, segmentsToText, sliceSegments, sliceText } from "./format.js";

export interface ToolDeps {
  client: ApiClient;
  /** Sleep between job polls. Replaceable in tests. */
  sleep?: (ms: number) => Promise<void>;
  /** Milliseconds between job polls. Default 2000. */
  pollIntervalMs?: number;
}

/** Annotations: reads that touch nothing. */
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
/** Annotations: spends credits and saves to the library, but a repeat is free (same video, same library). */
const SPENDS_CREDITS_IDEMPOTENT = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
/** Annotations: creates something new on every call. */
const CREATES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

const DEFAULT_WAIT_SECONDS = 40;
const MAX_WAIT_SECONDS = 120;
const FIRST_REQUEST_WAIT_MS_MAX = 10_000;

// ---- Results ----

function textResult(blocks: string[], structured?: Record<string, unknown>): CallToolResult {
  return {
    content: blocks.map((text) => ({ type: "text" as const, text })),
    ...(structured ? { structuredContent: structured } : {}),
  };
}

function jsonResult(value: Record<string, unknown>): CallToolResult {
  return textResult([JSON.stringify(value, null, 2)], value);
}

function errorResult(error: unknown): CallToolResult {
  if (error instanceof ApiError) {
    return {
      isError: true,
      content: [{ type: "text", text: formatError(error) }],
      structuredContent: {
        code: error.code,
        status: error.status,
        ...(error.retryAfter != null ? { retryAfter: error.retryAfter } : {}),
        ...(error.details ? { details: error.details } : {}),
      },
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    isError: true,
    content: [{ type: "text", text: `INTERNAL_ERROR: ${message}` }],
    structuredContent: { code: "INTERNAL_ERROR" },
  };
}

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    return errorResult(error);
  }
}

// ---- Shared input fields ----

const offsetField = z
  .number()
  .int()
  .min(0)
  .optional()
  .describe("Where to continue a long result. Use the `offset` a previous call reported as the next one. Default 0.");

const maxCharsField = z
  .number()
  .int()
  .min(1000)
  .max(MAX_MAX_CHARS)
  .optional()
  .describe(`Largest part of the text to return in one call (1000–${MAX_MAX_CHARS}, default ${DEFAULT_MAX_CHARS}).`);

const languageDescription =
  "Comma-separated priority list. Each entry is a caption language (`en`, `pt-BR`), `auto` (the video's own " +
  "captions in any language), `asr` (speech-to-text when there are no captions) or `asr-<code>` (speech-to-text in " +
  "that language). Default `auto`.";

function pagingLine(unit: string, start: number, shown: number, total: number, next: number | null): string {
  const first = Math.min(start, total);
  const range = `${unit} ${first}–${first + shown} of ${total}`;
  return next === null ? `${range}. Complete.` : `${range}. More follows: call again with offset=${next}.`;
}

// ---- Tools ----

export function registerTools(server: McpServer, deps: ToolDeps): void {
  const { client } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const pollMs = deps.pollIntervalMs ?? 2000;

  server.registerTool(
    "get_transcript",
    {
      title: "Get a YouTube transcript",
      description:
        "Get the transcript of a YouTube video (captions, or speech-to-text when the video has none). " +
        "Waits until the transcript is ready, up to `wait_seconds`; if it is still being made, returns a `job_id` " +
        "to pass back to this tool. Costs credits by video length (the same credits as the website); a video already " +
        "in the user's library is free, and the transcript is saved to the library. A video that costs more than " +
        "10 credits is refused with CREDITS_CONFIRMATION_REQUIRED until the user agrees and `confirm_credits` is true. " +
        "Long transcripts are returned in parts: follow `offset` until the result says Complete.",
      inputSchema: {
        url: z
          .string()
          .optional()
          .describe("YouTube watch link, youtu.be link, Shorts link, or a bare 11-character video id. Required unless `job_id` is given."),
        language: z.string().optional().describe(languageDescription),
        format: z
          .enum(["text", "json"])
          .optional()
          .describe("`text` (default): plain text. `json`: segments with `text`, `start` and `duration` in seconds."),
        include_timestamps: z
          .boolean()
          .optional()
          .describe("`text`: prefix lines with [m:ss]. `json`: keep start/duration. Default true."),
        confirm_credits: z
          .boolean()
          .optional()
          .describe("Set true only after the user agreed to spend more than 10 credits on this video."),
        wait_seconds: z
          .number()
          .int()
          .min(0)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(`How long to wait before returning a job_id (0–${MAX_WAIT_SECONDS}, default ${DEFAULT_WAIT_SECONDS}).`),
        job_id: z
          .string()
          .optional()
          .describe("A job_id returned earlier by this tool, to keep waiting for the same transcript. Costs nothing."),
        offset: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Where to continue a long transcript: a character offset for `text`, a segment index for `json`. Use the value the previous call reported."),
        max_chars: maxCharsField,
      },
      annotations: { title: "Get a YouTube transcript", ...SPENDS_CREDITS_IDEMPOTENT },
    },
    (args) =>
      run(async () => {
        const waitMs = (args.wait_seconds ?? DEFAULT_WAIT_SECONDS) * 1000;
        const deadline = Date.now() + waitMs;

        let response: TranscriptResponse;
        if (args.job_id) {
          response = await client.getJob(args.job_id);
        } else if (args.url) {
          response = await client.createTranscript(
            {
              url: args.url,
              language: args.language,
              format: args.format ?? "text",
              includeTimestamp: args.include_timestamps ?? true,
              sendMetadata: true,
              waitMs: Math.min(FIRST_REQUEST_WAIT_MS_MAX, waitMs),
              confirmCredits: args.confirm_credits,
            },
            randomUUID(),
          );
        } else {
          throw localError("INVALID_REQUEST", "Pass `url` to start a transcript, or `job_id` to continue one.");
        }

        while (response.status === "pending" || response.status === "processing") {
          if (Date.now() + pollMs > deadline) {
            return textResult(
              [
                `The transcript is still being made (status: ${response.status}${response.stage ? `, stage: ${response.stage}` : ""}). ` +
                  `Call get_transcript again with job_id="${response.jobId}" to keep waiting. Waiting costs no credits.`,
              ],
              { status: response.status, jobId: response.jobId, ...(response.stage ? { stage: response.stage } : {}) },
            );
          }
          await sleep(pollMs);
          response = await client.getJob(response.jobId);
        }

        if (response.status !== "success") {
          const failure = response.status === "failed" ? response.error : undefined;
          throw new ApiError({
            status: 0,
            code: failure?.code || "TRANSCRIPT_FAILED",
            message: failure?.message || "The transcript job failed.",
          });
        }

        return renderTranscript(response, args.format ?? "text", args.include_timestamps ?? true, args.offset ?? 0, args.max_chars ?? DEFAULT_MAX_CHARS);
      }),
  );

  server.registerTool(
    "search_youtube",
    {
      title: "Search YouTube",
      description:
        "Search YouTube for videos, channels or playlists, or search inside one channel with `channel`. " +
        "Returns ids, links, titles, channels, lengths, views and approximate publish dates; pass a video's link to " +
        "get_transcript to read it. Costs no credits; free accounts have a daily limit. The filters (`sort`, `uploaded`, `duration`, `captions`) " +
        "work for videos only, and not together with `channel`.",
      inputSchema: {
        query: z.string().min(1).max(200).describe("What to search for."),
        type: z.enum(["video", "channel", "playlist"]).optional().describe("What to find. Default `video`."),
        channel: z.string().optional().describe("Search only this channel's videos: a @handle, channel id or channel link."),
        sort: z.enum(["relevance", "views"]).optional().describe("Order. Default `relevance`. YouTube has no newest-first order."),
        uploaded: z.enum(["hour", "day", "week", "month", "year"]).optional().describe("Only videos uploaded within this period."),
        duration: z.enum(["short", "medium", "long"]).optional().describe("Under 4 minutes, 4 to 20 minutes, or over 20 minutes."),
        captions: z.boolean().optional().describe("Only videos with uploaded (not auto-generated) captions."),
        page: z.number().int().min(1).max(10).optional().describe("Page number, 1 to 10. Default 1."),
        limit: z.number().int().min(1).max(50).optional().describe("Results per page (1 to 50, default 20)."),
      },
      annotations: { title: "Search YouTube", ...READ_ONLY },
    },
    ({ query, ...filters }) => run(async () => jsonResult(await client.search({ q: query, ...filters }))),
  );

  server.registerTool(
    "get_video_info",
    {
      title: "Get YouTube video details",
      description:
        "Details of a YouTube video and its caption languages: title, channel, length, publish date, chapters, " +
        "`availableLanguages` and `captionTracks`. Free. Use it before get_transcript to pick a `language`.",
      inputSchema: {
        video: z.string().describe("YouTube watch link, youtu.be link, Shorts link, or a bare 11-character video id."),
      },
      annotations: { title: "Get YouTube video details", ...READ_ONLY },
    },
    ({ video }) => run(async () => jsonResult(await client.getVideoInfo(video))),
  );

  server.registerTool(
    "list_transcripts",
    {
      title: "List saved transcripts",
      description:
        "List the transcripts in the user's library (every transcript they made with get_transcript or a batch), " +
        "with title, channel, language, word count and date. Free. Returns one page; `total` says how many exist.",
      inputSchema: {
        q: z.string().optional().describe("Search titles and channels."),
        lang: z.string().optional().describe("Only transcripts in this language (for example `en`)."),
        sort: z.enum(["recent", "oldest", "title"]).optional().describe("Order. Default `recent`."),
        page: z.number().int().min(1).optional().describe("Page number, from 1. Default 1."),
        page_size: z.number().int().min(1).max(100).optional().describe("Results per page (1–100, default 24)."),
      },
      annotations: { title: "List saved transcripts", ...READ_ONLY },
    },
    (args) =>
      run(async () =>
        jsonResult(
          await client.listTranscripts({
            q: args.q,
            lang: args.lang,
            sort: args.sort,
            page: args.page,
            pageSize: args.page_size,
          }),
        ),
      ),
  );

  server.registerTool(
    "download_transcript",
    {
      title: "Download a saved transcript as a file",
      description:
        "Read a transcript from the user's library as a file: `txt`, `srt`, `vtt`, `json` or `md`. Free. Only works " +
        "for transcripts the user's account already made (run get_transcript first). " +
        "Long files are returned in parts: follow `offset` until the result says Complete.",
      inputSchema: {
        video: z.string().describe("YouTube watch link, youtu.be link, Shorts link, or a bare 11-character video id."),
        format: z.enum(["txt", "srt", "vtt", "json", "md"]).optional().describe("File format. Default `txt`."),
        language: z.string().optional().describe("Which saved language to read. Omit for the latest."),
        offset: offsetField,
        max_chars: maxCharsField,
      },
      annotations: { title: "Download a saved transcript as a file", ...READ_ONLY },
    },
    (args) =>
      run(async () => {
        const format = args.format ?? "txt";
        const file = await client.downloadTranscript(args.video, { format, language: args.language });
        const offset = args.offset ?? 0;
        const slice = sliceText(file, offset, args.max_chars ?? DEFAULT_MAX_CHARS);
        return textResult(
          [pagingLine("Characters", offset, slice.content.length, slice.total, slice.nextOffset), slice.content],
          { format, totalChars: slice.total, nextOffset: slice.nextOffset, complete: slice.nextOffset === null },
        );
      }),
  );

  server.registerTool(
    "create_batch",
    {
      title: "Transcribe many videos",
      description:
        "Start a batch that transcribes many videos, a playlist or a channel. Give exactly one of `items`, `playlist` " +
        "or `channel`. Needs a subscription or a credit pack (see get_usage: `batch.itemsPerJob` is 0 until then). " +
        "Each video costs credits when it finishes; failed videos are not charged. It runs in the background: " +
        "follow it with get_batch, then read it with export_batch. Each call starts a new batch.",
      inputSchema: {
        items: z.array(z.string()).min(1).max(1000).optional().describe("Video links or ids (up to 1,000, and no more than `batch.itemsPerJob` from get_usage)."),
        playlist: z.string().optional().describe("A playlist link or id."),
        channel: z.string().optional().describe("A channel link, @handle or id."),
        language: z.string().optional().describe(languageDescription),
        limit: z.number().int().min(1).max(1000).optional().describe("Playlist or channel: transcribe at most this many videos."),
        name: z.string().max(200).optional().describe("A name for the batch."),
      },
      annotations: { title: "Transcribe many videos", ...CREATES },
    },
    (args) =>
      run(async () => {
        const given = [args.items, args.playlist, args.channel].filter((v) => v !== undefined).length;
        if (given !== 1) {
          throw localError("INVALID_REQUEST", "Pass exactly one of `items`, `playlist` or `channel`.");
        }
        return jsonResult(
          await client.createBatch({
            items: args.items,
            playlist: args.playlist,
            channel: args.channel,
            language: args.language,
            limit: args.limit,
            name: args.name,
          }),
        );
      }),
  );

  server.registerTool(
    "get_batch",
    {
      title: "Check a batch",
      description:
        "Status of a batch and one page of its videos: `batch.status` (`pending`, `processing`, `completed`, `failed`), " +
        "counts, and each video's status and error. Free. Use `next_page_token` from a result to read the next page.",
      inputSchema: {
        batch_id: z.string().describe("The batch id from create_batch."),
        max_results: z.number().int().min(1).max(500).optional().describe("Videos per page (1–500)."),
        page_token: z.string().optional().describe("The `nextPageToken` of the previous page."),
      },
      annotations: { title: "Check a batch", ...READ_ONLY },
    },
    (args) =>
      run(async () =>
        jsonResult(await client.getBatch(args.batch_id, { maxResults: args.max_results, pageToken: args.page_token })),
      ),
  );

  server.registerTool(
    "export_batch",
    {
      title: "Export a batch's transcripts",
      description:
        "Read a batch's transcripts as one text file: `csv` (one row per video), `md`, `txt`, `json`, `srt`, `vtt`, or `report` (a CSV of how each video went, without transcripts). Free. " +
        "Zip downloads are not offered here (they are binary). " +
        "Long files are returned in parts: follow `offset` until the result says Complete.",
      inputSchema: {
        batch_id: z.string().describe("The batch id from create_batch."),
        format: z.enum(["csv", "md", "txt", "json", "srt", "vtt", "report"]).optional().describe("File format. Default `txt`."),
        timestamps: z.boolean().optional().describe("Keep timestamps. Default true."),
        offset: offsetField,
        max_chars: maxCharsField,
      },
      annotations: { title: "Export a batch's transcripts", ...READ_ONLY },
    },
    (args) =>
      run(async () => {
        const format = args.format ?? "txt";
        const file = await client.exportBatch(args.batch_id, { format, timestamps: args.timestamps });
        const offset = args.offset ?? 0;
        const slice = sliceText(file, offset, args.max_chars ?? DEFAULT_MAX_CHARS);
        return textResult(
          [pagingLine("Characters", offset, slice.content.length, slice.total, slice.nextOffset), slice.content],
          { format, totalChars: slice.total, nextOffset: slice.nextOffset, complete: slice.nextOffset === null },
        );
      }),
  );

  server.registerTool(
    "get_usage",
    {
      title: "Check credits and limits",
      description:
        "The account's credits and limits: `credits.available` (bought balance plus free credits left today), " +
        "free credits used today and when they reset, whether batches are unlocked (`batch.itemsPerJob`), and task " +
        "concurrency. Free. Check it before a large or batch job.",
      inputSchema: {},
      annotations: { title: "Check credits and limits", ...READ_ONLY },
    },
    () => run(async () => jsonResult(await client.getUsage())),
  );
}

// ---- Rendering ----

function renderTranscript(
  result: TranscriptResult,
  format: "text" | "json",
  includeTimestamps: boolean,
  offset: number,
  maxChars: number,
): CallToolResult {
  const meta = result.metadata ?? {};
  const t = result.transcript;
  const title = (meta.title as string | null | undefined) ?? t?.title ?? null;
  const channel = (meta.channel as string | null | undefined) ?? t?.channel ?? null;
  const info: Record<string, unknown> = {
    ...(title ? { title } : {}),
    ...(channel ? { channel } : {}),
    language: result.language,
    ...(result.lengthText ? { duration: result.lengthText } : {}),
    ...(t?.origin ? { origin: t.origin } : {}),
    ...(result.cached !== undefined ? { cached: result.cached } : {}),
    ...(result.jobId ? { jobId: result.jobId } : {}),
  };
  const head = Object.entries(info)
    .filter(([key]) => key !== "jobId")
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join("\n");

  const segments = t?.segments;
  if (format === "json" && segments) {
    const slice = sliceSegments(segments, offset, maxChars);
    return textResult(
      [
        `${head}\n${pagingLine("Segments", offset, slice.segments.length, slice.total, slice.nextOffset)}`,
        JSON.stringify(slice.segments),
      ],
      { ...info, format: "json", totalSegments: slice.total, nextOffset: slice.nextOffset, complete: slice.nextOffset === null },
    );
  }

  const full = typeof result.text === "string" ? result.text : segments ? segmentsToText(segments, includeTimestamps) : "";
  const slice = sliceText(full, offset, maxChars);
  return textResult(
    [`${head}\n${pagingLine("Characters", offset, slice.content.length, slice.total, slice.nextOffset)}`, slice.content],
    { ...info, format: "text", totalChars: slice.total, nextOffset: slice.nextOffset, complete: slice.nextOffset === null },
  );
}
