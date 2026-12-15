import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ClientOptions } from "./client.js";
import { createServer, type CreateServerOptions } from "./server.js";
import { API_KEYS_URL, SERVER_NAME, VERSION } from "./version.js";

const MAX_BODY_BYTES = 1_000_000;

const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "authorization, x-api-key, content-type, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers": "mcp-session-id",
};

export interface HttpAppOptions {
  /** REST API base URL the tools call. */
  baseUrl?: string | undefined;
  /** Seconds for one REST request. */
  timeout?: number | undefined;
  /** Replaces the global fetch (tests). */
  fetch?: ClientOptions["fetch"];
  tools?: CreateServerOptions["tools"];
}

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) return;
  res.writeHead(status, { "content-type": "application/json", ...CORS_HEADERS, ...headers });
  res.end(JSON.stringify(body));
}

function rpcError(res: ServerResponse, status: number, code: number, message: string, headers: Record<string, string> = {}): void {
  send(res, status, { jsonrpc: "2.0", error: { code, message }, id: null }, headers);
}

/** The caller's API key: `Authorization: Bearer <key>` or `X-API-Key: <key>`. */
export function apiKeyFrom(headers: IncomingMessage["headers"]): string | undefined {
  const auth = headers.authorization;
  const match = typeof auth === "string" ? /^Bearer\s+(.+)$/i.exec(auth) : null;
  if (match?.[1]?.trim()) return match[1].trim();
  const direct = headers["x-api-key"];
  const value = Array.isArray(direct) ? direct[0] : direct;
  return value?.trim() || undefined;
}

/**
 * The request handler of the remote (Streamable HTTP) server.
 *
 * Stateless: every `POST /mcp` gets its own server, built with the key from that
 * request's headers, and forwards that key to the REST API. No key is stored.
 */
export function createHttpApp(options: HttpAppOptions = {}): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  return async (req, res) => {
    const path = (req.url ?? "/").split("?")[0];

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS_HEADERS);
      res.end();
      return;
    }
    if (req.method === "GET" && path === "/healthz") {
      send(res, 200, { status: "ok", name: SERVER_NAME, version: VERSION });
      return;
    }
    if (path !== "/mcp") {
      send(res, 404, { error: { code: "NOT_FOUND", message: "The MCP endpoint is POST /mcp." } });
      return;
    }
    if (req.method !== "POST") {
      rpcError(res, 405, -32000, "Method not allowed. This server is stateless: use POST /mcp.", { allow: "POST, OPTIONS" });
      return;
    }

    const apiKey = apiKeyFrom(req.headers);
    if (!apiKey) {
      rpcError(
        res,
        401,
        -32001,
        `API_KEY_REQUIRED: send your API key as "Authorization: Bearer ytt_..." (or "X-API-Key"). Create one at ${API_KEYS_URL}.`,
        { "www-authenticate": 'Bearer realm="youtubetranscript-mcp"' },
      );
      return;
    }

    const length = Number(req.headers["content-length"] ?? 0);
    if (length > MAX_BODY_BYTES) {
      rpcError(res, 413, -32000, "Request body too large.");
      return;
    }

    const server = createServer({
      apiKey,
      baseUrl: options.baseUrl,
      timeout: options.timeout,
      fetch: options.fetch,
      tools: options.tools,
    });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      for (const [name, value] of Object.entries(CORS_HEADERS)) res.setHeader(name, value);
      await transport.handleRequest(req, res);
    } catch (error) {
      rpcError(res, 500, -32603, `Internal server error: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
}
