import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ApiClient, type ClientOptions } from "./client.js";
import { registerTools, type ToolDeps } from "./tools.js";
import { SERVER_NAME, VERSION } from "./version.js";

const INSTRUCTIONS = [
  "YouTubeTranscript.net: search YouTube and get transcripts with timestamps.",
  "No link yet? search_youtube finds videos, channels and playlists for free.",
  "Start with get_video_info to see the caption languages, then get_transcript.",
  "get_transcript spends credits by video length (free if the video is already in the library) and asks for confirmation above 10 credits.",
  "Long transcripts come back in parts: keep calling with the reported `offset` until the result says Complete.",
  "Batches (create_batch) need a subscription or a credit pack; check get_usage first.",
].join(" ");

export interface CreateServerOptions extends ClientOptions {
  /** Passed to the tools. Tests use it to skip real waiting. */
  tools?: Pick<ToolDeps, "sleep" | "pollIntervalMs">;
}

/**
 * Builds an MCP server whose tools call the REST API with `apiKey`.
 * The key is held only in this server instance; nothing is stored.
 */
export function createServer(options: CreateServerOptions = {}): McpServer {
  const { tools, ...clientOptions } = options;
  const server = new McpServer({ name: SERVER_NAME, version: VERSION }, { instructions: INSTRUCTIONS });
  registerTools(server, { client: new ApiClient(clientOptions), ...tools });
  return server;
}
