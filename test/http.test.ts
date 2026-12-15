import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createHttpApp } from "../src/http-app.js";
import { json, mockFetch } from "./helpers.js";

let server: Server | undefined;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});

async function start(respond: Parameters<typeof mockFetch>[0]) {
  const { fetch, calls } = mockFetch(respond);
  const app = createHttpApp({ baseUrl: "https://api.example.test", fetch, tools: { sleep: async () => {}, pollIntervalMs: 1 } });
  server = createServer((req, res) => void app(req, res));
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, calls };
}

const MCP_HEADERS = { "content-type": "application/json", accept: "application/json, text/event-stream" };

function rpc(method: string, params: unknown = {}, id = 1) {
  return JSON.stringify({ jsonrpc: "2.0", id, method, params });
}

const INIT = {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "test", version: "0" },
};

describe("remote HTTP server", () => {
  it("answers /healthz without a key", async () => {
    const { base } = await start(() => json(200, {}));
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "ok", name: "youtubetranscript-mcp" });
  });

  it("rejects /mcp without a key (401, nothing forwarded)", async () => {
    const { base, calls } = await start(() => json(200, {}));
    const res = await fetch(`${base}/mcp`, { method: "POST", headers: MCP_HEADERS, body: rpc("initialize", INIT) });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain("Bearer");
    expect(JSON.stringify(await res.json())).toContain("API_KEY_REQUIRED");
    expect(calls).toHaveLength(0);
  });

  it("initialises and lists the tools with Authorization: Bearer", async () => {
    const { base } = await start(() => json(200, {}));
    const headers = { ...MCP_HEADERS, authorization: "Bearer ytt_remote" };
    const init = await fetch(`${base}/mcp`, { method: "POST", headers, body: rpc("initialize", INIT) });
    expect(init.status).toBe(200);
    expect((await init.json()).result.serverInfo.name).toBe("youtubetranscript-mcp");

    const list = await fetch(`${base}/mcp`, { method: "POST", headers, body: rpc("tools/list", {}, 2) });
    const body = await list.json();
    expect(body.result.tools).toHaveLength(8);
  });

  it("forwards the caller's Bearer key to the REST API", async () => {
    const { base, calls } = await start(() => json(200, { credits: { available: 5 } }));
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, authorization: "Bearer ytt_alice" },
      body: rpc("tools/call", { name: "get_usage", arguments: {} }),
    });
    const body = await res.json();
    expect(body.result.isError).toBeFalsy();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.toString()).toBe("https://api.example.test/v1/usage");
    expect(calls[0]!.headers.authorization).toBe("Bearer ytt_alice");
  });

  it("accepts X-API-Key and forwards it as a Bearer key", async () => {
    const { base, calls } = await start(() => json(200, {}));
    await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, "x-api-key": "ytt_bob" },
      body: rpc("tools/call", { name: "get_usage", arguments: {} }),
    });
    expect(calls[0]!.headers.authorization).toBe("Bearer ytt_bob");
  });

  it("keeps concurrent callers' keys apart", async () => {
    const { base, calls } = await start((call) => json(200, { key: call.headers.authorization }));
    const call = (key: string) =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { ...MCP_HEADERS, authorization: `Bearer ${key}` },
        body: rpc("tools/call", { name: "get_usage", arguments: {} }),
      }).then((r) => r.json());
    const [a, b] = await Promise.all([call("ytt_a"), call("ytt_b")]);
    expect(a.result.structuredContent.key).toBe("Bearer ytt_a");
    expect(b.result.structuredContent.key).toBe("Bearer ytt_b");
    expect(calls).toHaveLength(2);
  });

  it("passes API errors through as tool errors", async () => {
    const { base } = await start(() => json(401, { error: { code: "INVALID_API_KEY", message: "Unknown key." } }));
    const res = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, authorization: "Bearer ytt_bad" },
      body: rpc("tools/call", { name: "get_usage", arguments: {} }),
    });
    const body = await res.json();
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toContain("INVALID_API_KEY");
  });

  it("is stateless: GET and DELETE on /mcp answer 405, other paths 404, OPTIONS 204", async () => {
    const { base } = await start(() => json(200, {}));
    const headers = { authorization: "Bearer ytt_x" };
    expect((await fetch(`${base}/mcp`, { method: "GET", headers })).status).toBe(405);
    expect((await fetch(`${base}/mcp`, { method: "DELETE", headers })).status).toBe(405);
    expect((await fetch(`${base}/nope`, { headers })).status).toBe(404);
    const options = await fetch(`${base}/mcp`, { method: "OPTIONS" });
    expect(options.status).toBe(204);
    expect(options.headers.get("access-control-allow-headers")).toContain("authorization");
  });
});
