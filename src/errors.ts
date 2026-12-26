import { API_KEYS_URL } from "./version.js";

export interface ApiErrorInit {
  status: number;
  code: string;
  message: string;
  retryAfter?: number | null;
  details?: Record<string, unknown> | null;
}

/** An error answered by the API, or raised locally (network, timeout, validation). */
export class ApiError extends Error {
  /** HTTP status; `0` for local errors. */
  readonly status: number;
  /** The API's `error.code`, `HTTP_<status>`, or a local code (`NETWORK_ERROR`, `TIMEOUT`, ...). */
  readonly code: string;
  /** Seconds from the `Retry-After` header, if any. */
  readonly retryAfter: number | null;
  /** The API's `error` object as sent (`availableLanguages`, `creditsRequired`, ...). */
  readonly details: Record<string, unknown> | null;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = "ApiError";
    this.status = init.status;
    this.code = init.code;
    this.retryAfter = init.retryAfter ?? null;
    this.details = init.details ?? null;
  }

  /** True for 429, 5xx and network failures. */
  get retryable(): boolean {
    return this.status === 429 || this.status >= 500 || this.code === "NETWORK_ERROR";
  }
}

export function localError(code: string, message: string): ApiError {
  return new ApiError({ status: 0, code, message });
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function num(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/**
 * Turns an error into text an agent can act on: what happened, then what to do.
 * The advice is keyed on the API's stable error codes.
 */
export function formatError(error: ApiError): string {
  const lines: string[] = [`${error.code}: ${error.message}`];
  const d = error.details ?? {};

  switch (error.code) {
    case "API_KEY_REQUIRED":
    case "INVALID_API_KEY":
      lines.push(
        `The API key is missing, unknown or revoked. Create one at ${API_KEYS_URL} and ` +
          "set it as YTT_API_KEY (stdio) or send it as `Authorization: Bearer ytt_...` (remote).",
      );
      break;
    case "INSUFFICIENT_CREDITS": {
      const need = num(d.creditsRequired);
      const have = num(d.creditsAvailable);
      if (need !== undefined || have !== undefined) {
        lines.push(`Credits required: ${need ?? "unknown"}, available: ${have ?? "unknown"}.`);
      }
      const actionUrl = typeof d.actionUrl === "string" ? d.actionUrl : "https://youtubetranscript.net";
      lines.push(
        `Not enough credits. Tell the user to add credits at ${actionUrl}, or retry after the free daily credits reset. ` +
          "Videos already in the user's library cost nothing.",
      );
      break;
    }
    case "CREDITS_CONFIRMATION_REQUIRED": {
      const need = num(d.creditsRequired);
      lines.push(
        `This video costs ${need ?? "more than 10"} credits. Ask the user to confirm, then call get_transcript again ` +
          "with confirm_credits=true. Do not set it without the user's agreement.",
      );
      break;
    }
    case "NO_TRANSCRIPT":
      lines.push(
        "This video has no transcript available (or the transcript is not in the user's library). " +
          'Try language="auto,asr" to allow speech-to-text, or check get_video_info for caption languages.',
      );
      break;
    case "LANGUAGE_NOT_AVAILABLE": {
      const langs = strings(d.availableLanguages);
      if (langs.length > 0) lines.push(`Available languages: ${langs.join(", ")}.`);
      lines.push('Retry with one of these as `language`, or use "auto" for the video\'s own captions.');
      break;
    }
    case "INVALID_VIDEO":
      lines.push("The video link or id was not recognised. Pass a YouTube watch, youtu.be or Shorts link, or an 11-character video id.");
      break;
    case "RATE_LIMITED":
      lines.push(
        error.retryAfter != null
          ? `Rate limited. Wait ${error.retryAfter} seconds before the next call.`
          : "Rate limited. Wait a moment before the next call.",
      );
      break;
    case "TIMEOUT":
      lines.push("The request to the YouTubeTranscript.net API timed out. It is safe to try again.");
      break;
    case "NETWORK_ERROR":
      lines.push("Could not reach the YouTubeTranscript.net API. Check the network and YTT_BASE_URL, then try again.");
      break;
    default:
      if (error.status === 402) {
        lines.push("Payment or credits are required for this request (batches need a subscription or a credit pack).");
      } else if (error.status === 422) {
        lines.push("This video can not be transcribed (private, age-restricted, live, ...).");
      } else if (error.status === 429 && error.retryAfter != null) {
        lines.push(`Wait ${error.retryAfter} seconds before the next call.`);
      } else if (error.status >= 500) {
        lines.push("The API had a server error. Try again in a moment.");
      }
  }
  return lines.join("\n");
}
