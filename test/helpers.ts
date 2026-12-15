import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FetchLike } from "../src/client.js";
import { createServer } from "../src/server.js";

export interface Call {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

export type Responder = (call: Call) => Response;

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

export function text(status: number, body: string, contentType = "text/plain"): Response {
  return new Response(body, { status, headers: { "content-type": contentType } });
}

/** A fetch that records every call and answers from `respond`. */
export function mockFetch(respond: Responder): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (input, init) => {
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const call: Call = {
      url: new URL(input),
      method: init.method ?? "GET",
      headers,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    };
    calls.push(call);
    return respond(call);
  };
  return { fetch, calls };
}

/** Answers from a queue, one response per call. */
export function sequence(...responses: Array<Response | (() => Response)>): Responder {
  let i = 0;
  return () => {
    const next = responses[Math.min(i++, responses.length - 1)]!;
    return typeof next === "function" ? next() : next.clone();
  };
}

export async function connect(options: { respond: Responder; apiKey?: string | undefined; noKey?: boolean }) {
  const { fetch, calls } = mockFetch(options.respond);
  const server = createServer({
    apiKey: options.noKey ? undefined : (options.apiKey ?? "ytt_testkey"),
    baseUrl: "https://api.example.test",
    fetch,
    maxRetries: 2,
    sleep: async () => {},
    tools: { sleep: async () => {}, pollIntervalMs: 1 },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return { client, calls, close: () => client.close() };
}

/** The text of the first content block of a tool result. */
export function firstText(result: unknown): string {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return content[0]!.text;
}

export function allText(result: unknown): string {
  return (result as { content: Array<{ text: string }> }).content.map((c) => c.text).join("\n");
}
