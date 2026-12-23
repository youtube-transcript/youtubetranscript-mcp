import { describe, expect, it } from "vitest";
import { allText, connect, firstText, json, sequence, text } from "./helpers.js";

const SUCCESS_TEXT = {
  status: "success",
  jobId: "11111111-1111-4111-8111-111111111111",
  cached: false,
  language: "en",
  format: "text",
  lengthText: "0:19",
  metadata: { title: "Me at the zoo", channel: "jawed" },
  text: "[0:01] All right, so here we are\n[0:05] in front of the elephants",
};

const SUCCESS_JSON = {
  status: "success",
  language: "en",
  format: "json",
  lengthText: "0:19",
  transcript: {
    title: "Me at the zoo",
    channel: "jawed",
    lang: "en",
    segments: [
      { text: "All right, so here we are", start: 1, duration: 4 },
      { text: "in front of the elephants", start: 5, duration: 3 },
      { text: "the cool thing about these guys", start: 8, duration: 4 },
    ],
  },
};

describe("tools/list", () => {
  it("lists every tool with annotations", async () => {
    const { client, close } = await connect({ respond: () => json(200, {}) });
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(
      [
        "create_batch",
        "download_transcript",
        "export_batch",
        "get_batch",
        "get_transcript",
        "get_usage",
        "get_video_info",
        "list_transcripts",
        "search_youtube",
      ].sort(),
    );
    for (const tool of tools) {
      expect(tool.description?.length ?? 0).toBeGreaterThan(40);
      expect(tool.annotations).toBeDefined();
    }
    const byName = Object.fromEntries(tools.map((t) => [t.name, t.annotations]));
    for (const name of ["search_youtube", "get_video_info", "list_transcripts", "download_transcript", "get_batch", "export_batch", "get_usage"]) {
      expect(byName[name]).toMatchObject({ readOnlyHint: true, destructiveHint: false });
    }
    expect(byName.get_transcript).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: true });
    expect(byName.create_batch).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
    await close();
  });
});

describe("get_transcript", () => {
  it("POSTs /v1/transcript with the mapped body, auth and an Idempotency-Key", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, SUCCESS_TEXT) });
    const result = await client.callTool({
      name: "get_transcript",
      arguments: {
        url: "https://youtu.be/jNQXAC9IVRw",
        language: "en,auto",
        include_timestamps: false,
        confirm_credits: true,
        wait_seconds: 5,
      },
    });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url.toString()).toBe("https://api.example.test/v1/transcript");
    expect(call.headers.authorization).toBe("Bearer ytt_testkey");
    expect(call.headers["idempotency-key"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(call.body).toEqual({
      url: "https://youtu.be/jNQXAC9IVRw",
      language: "en,auto",
      format: "text",
      includeTimestamp: false,
      sendMetadata: true,
      waitMs: 5000,
      confirmCredits: true,
    });
    expect(result.isError).toBeFalsy();
    const out = allText(result);
    expect(out).toContain("title: Me at the zoo");
    expect(out).toContain("Complete.");
    expect(out).toContain("in front of the elephants");
    expect(result.structuredContent).toMatchObject({ format: "text", complete: true, nextOffset: null });
    await close();
  });

  it("asks the API for at most 10 s on the first request", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, SUCCESS_TEXT) });
    await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw" } });
    expect((calls[0]!.body as { waitMs: number }).waitMs).toBe(10_000);
    await close();
  });

  it("polls the job on 202 until it succeeds", async () => {
    const jobId = "22222222-2222-4222-8222-222222222222";
    const { client, calls, close } = await connect({
      respond: sequence(
        json(202, { status: "pending", jobId }),
        json(200, { status: "processing", jobId, stage: "asr" }),
        json(200, SUCCESS_TEXT),
      ),
    });
    const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw", wait_seconds: 30 } });
    expect(calls.map((c) => `${c.method} ${c.url.pathname}`)).toEqual([
      "POST /v1/transcript",
      `GET /v1/transcript/job/${jobId}`,
      `GET /v1/transcript/job/${jobId}`,
    ]);
    expect(allText(result)).toContain("in front of the elephants");
    await close();
  });

  it("returns the job_id when the wait budget is used up", async () => {
    const jobId = "33333333-3333-4333-8333-333333333333";
    const { client, calls, close } = await connect({ respond: () => json(202, { status: "processing", jobId, stage: "asr" }) });
    const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw", wait_seconds: 0 } });
    expect(result.isError).toBeFalsy();
    expect(firstText(result)).toContain(`job_id="${jobId}"`);
    expect(result.structuredContent).toMatchObject({ status: "processing", jobId });
    expect(calls).toHaveLength(1);
    await close();
  });

  it("continues a job with job_id (GET, no new charge)", async () => {
    const jobId = "44444444-4444-4444-8444-444444444444";
    const { client, calls, close } = await connect({ respond: () => json(200, SUCCESS_TEXT) });
    const result = await client.callTool({ name: "get_transcript", arguments: { job_id: jobId } });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url.pathname).toBe(`/v1/transcript/job/${jobId}`);
    expect(allText(result)).toContain("elephants");
    await close();
  });

  it("needs url or job_id", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, {}) });
    const result = await client.callTool({ name: "get_transcript", arguments: {} });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("INVALID_REQUEST");
    expect(calls).toHaveLength(0);
    await close();
  });

  it("turns a failed job into its error code", async () => {
    const { client, close } = await connect({
      respond: sequence(
        json(202, { status: "pending", jobId: "j1" }),
        json(200, { status: "failed", jobId: "j1", error: { code: "NO_TRANSCRIPT", message: "No captions." } }),
      ),
    });
    const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw", wait_seconds: 30 } });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("NO_TRANSCRIPT");
    await close();
  });

  it("returns segments for format=json", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, SUCCESS_JSON) });
    const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw", format: "json" } });
    expect((calls[0]!.body as { format: string }).format).toBe("json");
    const content = (result.content as Array<{ text: string }>)[1]!.text;
    expect(JSON.parse(content)).toHaveLength(3);
    expect(result.structuredContent).toMatchObject({ format: "json", totalSegments: 3, complete: true });
    await close();
  });

  it("returns long text in parts that join back to the whole", async () => {
    const lines = Array.from({ length: 400 }, (_, i) => `[0:${String(i % 60).padStart(2, "0")}] line number ${i}`);
    const full = lines.join("\n");
    const { client, close } = await connect({ respond: () => json(200, { ...SUCCESS_TEXT, text: full }) });
    let offset = 0;
    let rebuilt = "";
    let parts = 0;
    for (;;) {
      const result = await client.callTool({
        name: "get_transcript",
        arguments: { url: "jNQXAC9IVRw", offset, max_chars: 1000 },
      });
      const blocks = result.content as Array<{ text: string }>;
      rebuilt += blocks[1]!.text;
      parts++;
      const next = (result.structuredContent as { nextOffset: number | null }).nextOffset;
      if (next === null) break;
      expect(next).toBeGreaterThan(offset);
      offset = next;
    }
    expect(parts).toBeGreaterThan(3);
    expect(rebuilt).toBe(full);
    await close();
  });

  it("pages segments for format=json by segment index", async () => {
    const segments = Array.from({ length: 50 }, (_, i) => ({ text: `segment ${i}`, start: i, duration: 1 }));
    const { client, close } = await connect({
      respond: () => json(200, { ...SUCCESS_JSON, transcript: { ...SUCCESS_JSON.transcript, segments } }),
    });
    const seen: unknown[] = [];
    let offset = 0;
    for (;;) {
      const result = await client.callTool({
        name: "get_transcript",
        arguments: { url: "jNQXAC9IVRw", format: "json", offset, max_chars: 1000 },
      });
      seen.push(...JSON.parse((result.content as Array<{ text: string }>)[1]!.text));
      const next = (result.structuredContent as { nextOffset: number | null }).nextOffset;
      if (next === null) break;
      offset = next;
    }
    expect(seen).toEqual(segments);
    await close();
  });

  it("maps CREDITS_CONFIRMATION_REQUIRED to an instruction", async () => {
    const { client, close } = await connect({
      respond: () =>
        json(409, { error: { code: "CREDITS_CONFIRMATION_REQUIRED", message: "Confirm.", creditsRequired: 24, creditsAvailable: 100 } }),
    });
    const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw" } });
    expect(result.isError).toBe(true);
    const out = firstText(result);
    expect(out).toContain("24 credits");
    expect(out).toContain("confirm_credits=true");
    expect(result.structuredContent).toMatchObject({ code: "CREDITS_CONFIRMATION_REQUIRED", status: 409 });
    await close();
  });
});

describe("error mapping", () => {
  const cases: Array<[number, Record<string, unknown>, string[]]> = [
    [401, { code: "INVALID_API_KEY", message: "Bad key." }, ["INVALID_API_KEY", "account/api-keys"]],
    [
      402,
      { code: "INSUFFICIENT_CREDITS", message: "Not enough.", creditsRequired: 12, creditsAvailable: 3 },
      ["Credits required: 12", "available: 3"],
    ],
    [404, { code: "NO_TRANSCRIPT", message: "None." }, ["NO_TRANSCRIPT", "get_video_info"]],
    [
      404,
      { code: "LANGUAGE_NOT_AVAILABLE", message: "No fr.", availableLanguages: ["en", "de"] },
      ["Available languages: en, de"],
    ],
    [400, { code: "INVALID_VIDEO", message: "Bad link." }, ["INVALID_VIDEO", "11-character"]],
  ];
  for (const [status, error, expected] of cases) {
    it(`${status} ${String(error.code)}`, async () => {
      const { client, close } = await connect({ respond: () => json(status, { error }) });
      const result = await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw" } });
      expect(result.isError).toBe(true);
      for (const piece of expected) expect(firstText(result)).toContain(piece);
      expect((result.structuredContent as { code: string }).code).toBe(error.code);
      await close();
    });
  }

  it("429 tells the agent how long to wait (after retries)", async () => {
    const { client, calls, close } = await connect({
      respond: () => json(429, { error: { code: "RATE_LIMITED", message: "Slow down." } }, { "retry-after": "7" }),
    });
    const result = await client.callTool({ name: "get_usage", arguments: {} });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("Wait 7 seconds");
    expect(calls).toHaveLength(3); // 1 + 2 retries
    await close();
  });

  it("a missing key answers API_KEY_REQUIRED without calling the API", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, {}), noKey: true });
    const { tools } = await client.listTools();
    expect(tools.length).toBe(9);
    const result = await client.callTool({ name: "get_usage", arguments: {} });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("API_KEY_REQUIRED");
    expect(firstText(result)).toContain("YTT_API_KEY");
    expect(calls).toHaveLength(0);
    await close();
  });

  it("a non-JSON error body still gives a readable error", async () => {
    const { client, close } = await connect({ respond: () => text(502, "<html>Bad gateway</html>", "text/html") });
    const result = await client.callTool({ name: "get_video_info", arguments: { video: "jNQXAC9IVRw" } });
    expect(result.isError).toBe(true);
    expect(firstText(result)).toContain("HTTP_502");
    await close();
  });
});

describe("retries", () => {
  it("retries a GET on 503 and then succeeds", async () => {
    const { client, calls, close } = await connect({
      respond: sequence(json(503, { error: { code: "UNAVAILABLE", message: "Try later." } }), json(200, { credits: { available: 9 } })),
    });
    const result = await client.callTool({ name: "get_usage", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(calls).toHaveLength(2);
    await close();
  });

  it("does not retry create_batch", async () => {
    const { client, calls, close } = await connect({ respond: () => json(503, { error: { code: "UNAVAILABLE", message: "x" } }) });
    const result = await client.callTool({ name: "create_batch", arguments: { items: ["jNQXAC9IVRw"] } });
    expect(result.isError).toBe(true);
    expect(calls).toHaveLength(1);
    await close();
  });

  it("reuses one Idempotency-Key across retries of get_transcript", async () => {
    const { client, calls, close } = await connect({
      respond: sequence(json(500, { error: { code: "INTERNAL", message: "x" } }), json(200, SUCCESS_TEXT)),
    });
    await client.callTool({ name: "get_transcript", arguments: { url: "jNQXAC9IVRw" } });
    expect(calls).toHaveLength(2);
    expect(calls[0]!.headers["idempotency-key"]).toBe(calls[1]!.headers["idempotency-key"]);
    await close();
  });
});

describe("endpoint mapping", () => {
  it("get_video_info → GET /v1/transcript/info?url=", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, { title: "Me at the zoo", availableLanguages: ["en"] }) });
    const result = await client.callTool({ name: "get_video_info", arguments: { video: "https://youtu.be/jNQXAC9IVRw" } });
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url.pathname).toBe("/v1/transcript/info");
    expect(calls[0]!.url.searchParams.get("url")).toBe("https://youtu.be/jNQXAC9IVRw");
    expect(result.structuredContent).toMatchObject({ title: "Me at the zoo" });
    await close();
  });

  it("list_transcripts → GET /v1/library/transcripts with camelCase paging", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, { transcripts: [], total: 0, page: 2, pageSize: 10 }) });
    await client.callTool({
      name: "list_transcripts",
      arguments: { q: "zoo", lang: "en", sort: "title", page: 2, page_size: 10 },
    });
    expect(calls[0]!.url.pathname).toBe("/v1/library/transcripts");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ q: "zoo", lang: "en", sort: "title", page: "2", pageSize: "10" });
    await close();
  });

  it("download_transcript → GET …/youtube/{id}/download, text body", async () => {
    const { client, calls, close } = await connect({ respond: () => text(200, "1\n00:00:01,000 --> 00:00:04,000\nAll right\n") });
    const result = await client.callTool({
      name: "download_transcript",
      arguments: { video: "jNQXAC9IVRw", format: "srt", language: "en" },
    });
    expect(calls[0]!.url.pathname).toBe("/v1/library/transcripts/youtube/jNQXAC9IVRw/download");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ format: "srt", language: "en" });
    expect(allText(result)).toContain("00:00:01,000 --> 00:00:04,000");
    await close();
  });

  it("download_transcript encodes a full URL as the path segment and defaults to txt", async () => {
    const { client, calls, close } = await connect({ respond: () => text(200, "hello") });
    await client.callTool({ name: "download_transcript", arguments: { video: "https://youtu.be/jNQXAC9IVRw" } });
    expect(calls[0]!.url.pathname).toBe("/v1/library/transcripts/youtube/https%3A%2F%2Fyoutu.be%2FjNQXAC9IVRw/download");
    expect(calls[0]!.url.searchParams.get("format")).toBe("txt");
    await close();
  });

  it("create_batch → POST /v1/batch with items as {url}", async () => {
    const batch = { id: "b1", status: "processing", counts: { total: 2 } };
    const { client, calls, close } = await connect({ respond: () => json(202, { batch }) });
    const result = await client.callTool({
      name: "create_batch",
      arguments: { items: ["jNQXAC9IVRw", "9bZkp7q19f0"], language: "en", name: "Demo" },
    });
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url.pathname).toBe("/v1/batch");
    expect(calls[0]!.body).toEqual({ items: [{ url: "jNQXAC9IVRw" }, { url: "9bZkp7q19f0" }], language: "en", name: "Demo" });
    expect(calls[0]!.headers["idempotency-key"]).toBeUndefined();
    expect(result.structuredContent).toMatchObject({ batch });
    await close();
  });

  it("create_batch passes a playlist or a channel with limit", async () => {
    const { client, calls, close } = await connect({ respond: () => json(202, { batch: { id: "b" } }) });
    await client.callTool({ name: "create_batch", arguments: { playlist: "PL123", limit: 20 } });
    await client.callTool({ name: "create_batch", arguments: { channel: "@jawed" } });
    expect(calls[0]!.body).toEqual({ playlist: "PL123", limit: 20 });
    expect(calls[1]!.body).toEqual({ channel: "@jawed" });
    await close();
  });

  it("create_batch needs exactly one source", async () => {
    const { client, calls, close } = await connect({ respond: () => json(202, {}) });
    for (const args of [{}, { items: ["a"], playlist: "PL1" }]) {
      const result = await client.callTool({ name: "create_batch", arguments: args });
      expect(result.isError).toBe(true);
      expect(firstText(result)).toContain("exactly one");
    }
    expect(calls).toHaveLength(0);
    await close();
  });

  it("get_batch → GET /v1/batch/{id} with maxResults and pageToken", async () => {
    const { client, calls, close } = await connect({ respond: () => json(200, { batch: { id: "b1" }, items: [], nextPageToken: "n" }) });
    await client.callTool({ name: "get_batch", arguments: { batch_id: "b1", max_results: 50, page_token: "tok" } });
    expect(calls[0]!.url.pathname).toBe("/v1/batch/b1");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ maxResults: "50", pageToken: "tok" });
    await close();
  });

  it("export_batch → GET /v1/batch/{id}/export as text", async () => {
    const { client, calls, close } = await connect({ respond: () => text(200, "video,text\njNQXAC9IVRw,hello\n", "text/csv") });
    const result = await client.callTool({
      name: "export_batch",
      arguments: { batch_id: "b1", format: "csv", timestamps: false },
    });
    expect(calls[0]!.url.pathname).toBe("/v1/batch/b1/export");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ format: "csv", timestamps: "false" });
    expect(allText(result)).toContain("jNQXAC9IVRw,hello");
    await close();
  });

  it("get_usage → GET /v1/usage", async () => {
    const usage = { credits: { balance: 0, available: 30 }, batch: { itemsPerJob: 0 } };
    const { client, calls, close } = await connect({ respond: () => json(200, usage) });
    const result = await client.callTool({ name: "get_usage", arguments: {} });
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url.pathname).toBe("/v1/usage");
    expect(result.structuredContent).toEqual(usage);
    await close();
  });
});

describe("search_youtube", () => {
  it("sends the filters it was given and returns the results", async () => {
    const results = [{ type: "video", id: "jNQXAC9IVRw", title: "Me at the zoo" }];
    const { client, calls, close } = await connect({
      respond: () => json(200, { query: "zoo", type: "video", page: 1, hasMore: false, results }),
    });
    const result = await client.callTool({
      name: "search_youtube",
      arguments: { query: "zoo & co", uploaded: "week", captions: true, limit: 5 },
    });
    expect(calls[0]!.url.pathname).toBe("/v1/search");
    expect(Object.fromEntries(calls[0]!.url.searchParams)).toEqual({ q: "zoo & co", uploaded: "week", captions: "true", limit: "5" });
    expect(result.structuredContent).toMatchObject({ results });
    await close();
  });
});
