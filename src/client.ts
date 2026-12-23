import { ApiError, localError } from "./errors.js";
import { DEFAULT_BASE_URL, VERSION } from "./version.js";

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export interface ClientOptions {
  apiKey?: string | undefined;
  baseUrl?: string | undefined;
  /** Seconds for one HTTP request. Default 60. */
  timeout?: number | undefined;
  /** Automatic retries for safe requests. Default 2. */
  maxRetries?: number | undefined;
  fetch?: FetchLike | undefined;
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

type Query = Record<string, string | number | boolean | undefined>;

interface RequestSpec {
  method: "GET" | "POST";
  path: string;
  query?: Query;
  body?: unknown;
  headers?: Record<string, string>;
  /** Retry 429 / 5xx / network failures. Only for requests that are safe to repeat. */
  retry: boolean;
  responseType?: "json" | "text";
}

const MAX_RETRY_WAIT_SECONDS = 10;

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  const at = Date.parse(trimmed);
  return Number.isNaN(at) ? null : Math.max(0, (at - Date.now()) / 1000);
}

function backoffMs(attempt: number, retryAfter: number | null): number {
  if (retryAfter != null) return Math.min(retryAfter, MAX_RETRY_WAIT_SECONDS) * 1000;
  return 500 * 2 ** attempt + Math.random() * 250;
}

function compact(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const seg = (value: string): string => encodeURIComponent(value);

// ---- Response shapes (only the fields the tools read; the rest passes through) ----

export interface TranscriptSegment {
  text: string;
  start?: number;
  duration?: number;
}

export interface TranscriptResult {
  status: "success";
  jobId?: string;
  cached?: boolean;
  language: string;
  format: "json" | "text";
  lengthSeconds?: number | null;
  lengthText?: string;
  metadata?: Record<string, unknown>;
  transcript?: {
    externalId?: string;
    title?: string | null;
    channel?: string | null;
    lang?: string;
    origin?: string;
    durationSec?: number | null;
    segments: TranscriptSegment[];
  };
  text?: string;
}

export interface TranscriptJob {
  status: "pending" | "processing" | "failed";
  jobId: string;
  stage?: string;
  error?: { code?: string; message?: string };
}

export type TranscriptResponse = TranscriptResult | TranscriptJob;

export interface TranscriptRequest {
  url: string;
  language?: string | undefined;
  format?: "json" | "text" | undefined;
  includeTimestamp?: boolean | undefined;
  sendMetadata?: boolean | undefined;
  waitMs?: number | undefined;
  confirmCredits?: boolean | undefined;
}

export interface BatchCreateRequest {
  items?: string[] | undefined;
  playlist?: string | undefined;
  channel?: string | undefined;
  language?: string | undefined;
  limit?: number | undefined;
  name?: string | undefined;
}

/** A thin client for the YouTubeTranscript.net REST API (`/v1`). */
export class ApiClient {
  private readonly apiKey: string | undefined;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: ClientOptions = {}) {
    this.apiKey = options.apiKey?.trim() || undefined;
    this.baseUrl = (options.baseUrl?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = (options.timeout ?? 60) * 1000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    const impl = options.fetch ?? (globalThis as { fetch?: typeof fetch }).fetch;
    if (typeof impl !== "function") {
      throw localError("INVALID_REQUEST", "No global fetch found. Use Node 18+.");
    }
    this.fetchImpl = (input, init) => impl(input, init);
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  // ---- Transcripts ----

  /** `POST /v1/transcript`. Sends an Idempotency-Key, so retries never charge twice. */
  createTranscript(request: TranscriptRequest, idempotencyKey: string): Promise<TranscriptResponse> {
    return this.request({
      method: "POST",
      path: "/v1/transcript",
      body: compact({ ...request }),
      headers: { "Idempotency-Key": idempotencyKey },
      retry: true,
    });
  }

  /** `GET /v1/transcript/job/{id}`. */
  getJob(jobId: string): Promise<TranscriptResponse> {
    return this.request({ method: "GET", path: `/v1/transcript/job/${seg(jobId)}`, retry: true });
  }

  /** `GET /v1/transcript/info`. */
  getVideoInfo(video: string): Promise<Record<string, unknown>> {
    return this.request({ method: "GET", path: "/v1/transcript/info", query: { url: video }, retry: true });
  }

  // ---- Search ----

  /** `GET /v1/search`. Free. */
  search(query: {
    q: string;
    type?: string | undefined;
    channel?: string | undefined;
    sort?: string | undefined;
    uploaded?: string | undefined;
    duration?: string | undefined;
    captions?: boolean | undefined;
    page?: number | undefined;
    limit?: number | undefined;
  }): Promise<Record<string, unknown>> {
    return this.request({ method: "GET", path: "/v1/search", query, retry: true });
  }

  // ---- Library ----

  /** `GET /v1/library/transcripts`. */
  listTranscripts(query: {
    q?: string | undefined;
    lang?: string | undefined;
    sort?: string | undefined;
    page?: number | undefined;
    pageSize?: number | undefined;
  }): Promise<Record<string, unknown>> {
    return this.request({ method: "GET", path: "/v1/library/transcripts", query, retry: true });
  }

  /** `GET /v1/library/transcripts/youtube/{video}/download`, as text. */
  downloadTranscript(video: string, query: { format?: string; language?: string | undefined }): Promise<string> {
    return this.request({
      method: "GET",
      path: `/v1/library/transcripts/youtube/${seg(video)}/download`,
      query,
      retry: true,
      responseType: "text",
    });
  }

  // ---- Account ----

  /** `GET /v1/usage`. */
  getUsage(): Promise<Record<string, unknown>> {
    return this.request({ method: "GET", path: "/v1/usage", retry: true });
  }

  // ---- Batches ----

  /** `POST /v1/batch`. Never retried automatically: a repeat could be charged twice. */
  async createBatch(request: BatchCreateRequest): Promise<Record<string, unknown>> {
    return this.request({
      method: "POST",
      path: "/v1/batch",
      body: compact({
        items: request.items?.map((url) => ({ url })),
        playlist: request.playlist,
        channel: request.channel,
        language: request.language,
        limit: request.limit,
        name: request.name,
      }),
      retry: false,
    });
  }

  /** `GET /v1/batch/{id}`. */
  getBatch(batchId: string, query: { maxResults?: number | undefined; pageToken?: string | undefined }): Promise<Record<string, unknown>> {
    return this.request({ method: "GET", path: `/v1/batch/${seg(batchId)}`, query, retry: true });
  }

  /** `GET /v1/batch/{id}/export`, as text (`csv`, `txt`, `json`, `srt`, `vtt`). */
  exportBatch(batchId: string, query: { format: string; timestamps?: boolean | undefined }): Promise<string> {
    return this.request({
      method: "GET",
      path: `/v1/batch/${seg(batchId)}/export`,
      query: {
        format: query.format,
        timestamps: query.timestamps === undefined ? undefined : String(query.timestamps),
      },
      retry: true,
      responseType: "text",
    });
  }

  // ---- Transport ----

  private async request<T>(spec: RequestSpec): Promise<T> {
    if (!this.apiKey) {
      throw localError(
        "API_KEY_REQUIRED",
        "No API key. Set the YTT_API_KEY environment variable (stdio) or send `Authorization: Bearer ytt_...` (remote).",
      );
    }
    const maxAttempts = spec.retry ? this.maxRetries + 1 : 1;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.once<T>(spec, this.apiKey);
      } catch (error) {
        if (!(error instanceof ApiError) || !error.retryable || attempt + 1 >= maxAttempts) throw error;
        await this.sleep(backoffMs(attempt, error.retryAfter));
      }
    }
  }

  private buildUrl(path: string, query?: Query): string {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined && value !== "") params.set(key, String(value));
    }
    const qs = params.toString();
    return this.baseUrl + path + (qs ? `?${qs}` : "");
  }

  private async once<T>(spec: RequestSpec, apiKey: string): Promise<T> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey}`,
      "User-Agent": `youtubetranscript-mcp/${VERSION}`,
      Accept: spec.responseType === "text" ? "*/*" : "application/json",
      ...spec.headers,
    };
    let body: string | undefined;
    if (spec.body !== undefined) {
      body = JSON.stringify(spec.body);
      headers["Content-Type"] = "application/json";
    }

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);

    const transportError = (cause: unknown): ApiError =>
      timedOut
        ? localError("TIMEOUT", `The request timed out after ${this.timeoutMs / 1000}s.`)
        : localError("NETWORK_ERROR", `Network error: ${cause instanceof Error ? cause.message : String(cause)}`);

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.buildUrl(spec.path, spec.query), {
          method: spec.method,
          headers,
          body,
          signal: controller.signal,
        });
      } catch (cause) {
        throw transportError(cause);
      }

      let text: string;
      try {
        text = await response.text();
      } catch (cause) {
        throw transportError(cause);
      }

      if (!response.ok) throw this.httpError(response, text);
      if (spec.responseType === "text") return text as T;
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new ApiError({
          status: response.status,
          code: "INVALID_RESPONSE",
          message: "The API answered with a body that is not valid JSON.",
        });
      }
    } finally {
      clearTimeout(timer);
    }
  }

  private httpError(response: Response, text: string): ApiError {
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
    let code = `HTTP_${response.status}`;
    let message = text.trim().slice(0, 300) || response.statusText || `HTTP ${response.status}`;
    let details: Record<string, unknown> | null = null;
    try {
      const err = (JSON.parse(text) as { error?: unknown })?.error;
      if (err && typeof err === "object" && typeof (err as { code?: unknown }).code === "string") {
        details = err as Record<string, unknown>;
        code = (err as { code: string }).code;
        const m = (err as { message?: unknown }).message;
        message = typeof m === "string" && m ? m : code;
      }
    } catch {
      // not JSON: keep the HTTP_<status> fallback
    }
    return new ApiError({ status: response.status, code, message, retryAfter, details });
  }
}
