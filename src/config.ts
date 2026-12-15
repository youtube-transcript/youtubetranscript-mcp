import { DEFAULT_BASE_URL } from "./version.js";

export interface Config {
  apiKey: string | undefined;
  baseUrl: string;
  /** Seconds for one request to the REST API. */
  timeout: number;
  host: string;
  port: number;
}

function positiveInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Reads settings from environment variables. */
export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    apiKey: env.YTT_API_KEY?.trim() || undefined,
    baseUrl: (env.YTT_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    timeout: positiveInt(env.YTT_TIMEOUT, 60),
    host: env.HOST?.trim() || "0.0.0.0",
    port: positiveInt(env.PORT, 8788),
  };
}
