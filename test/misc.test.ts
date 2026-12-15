import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readConfig } from "../src/config.js";
import { ApiError, formatError } from "../src/errors.js";
import { formatClock, sliceSegments, sliceText } from "../src/format.js";
import { VERSION } from "../src/version.js";

describe("version", () => {
  it("matches package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(VERSION).toBe(pkg.version);
  });
});

describe("readConfig", () => {
  it("reads YTT_API_KEY and YTT_BASE_URL, with defaults", () => {
    expect(readConfig({})).toMatchObject({ apiKey: undefined, baseUrl: "https://api.youtubetranscript.net", port: 8788, timeout: 60 });
    expect(readConfig({ YTT_API_KEY: " ytt_x ", YTT_BASE_URL: "http://localhost:3461/", PORT: "9000", YTT_TIMEOUT: "5" })).toMatchObject({
      apiKey: "ytt_x",
      baseUrl: "http://localhost:3461",
      port: 9000,
      timeout: 5,
    });
  });
});

describe("formatError", () => {
  it("adds advice for rate limits and unknown codes", () => {
    expect(formatError(new ApiError({ status: 429, code: "RATE_LIMITED", message: "x", retryAfter: 3 }))).toContain("Wait 3 seconds");
    expect(formatError(new ApiError({ status: 422, code: "VIDEO_UNAVAILABLE", message: "private" }))).toContain("can not be transcribed");
    expect(formatError(new ApiError({ status: 0, code: "TIMEOUT", message: "slow" }))).toContain("safe to try again");
  });
});

describe("slicing", () => {
  it("slices text and reports the next offset", () => {
    const s = sliceText("abcdefghij", 0, 4);
    expect(s).toEqual({ content: "abcd", total: 10, nextOffset: 4 });
    expect(sliceText("abcdefghij", 8, 4)).toEqual({ content: "ij", total: 10, nextOffset: null });
    expect(sliceText("abc", 99, 4)).toEqual({ content: "", total: 3, nextOffset: null });
  });

  it("always returns at least one segment", () => {
    const segments = [{ text: "x".repeat(500) }, { text: "y" }];
    expect(sliceSegments(segments, 0, 10).segments).toHaveLength(1);
    expect(sliceSegments(segments, 0, 10).nextOffset).toBe(1);
  });

  it("formats clocks", () => {
    expect(formatClock(5)).toBe("0:05");
    expect(formatClock(65)).toBe("1:05");
    expect(formatClock(3725)).toBe("1:02:05");
  });
});
