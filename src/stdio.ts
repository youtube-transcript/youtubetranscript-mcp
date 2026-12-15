#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readConfig } from "./config.js";
import { createServer } from "./server.js";
import { VERSION } from "./version.js";

const HELP = `youtubetranscript-mcp ${VERSION}

MCP server for YouTubeTranscript.net (stdio).

Options:
  --http         Serve Streamable HTTP on /mcp instead of stdio (PORT, HOST)

Environment:
  YTT_API_KEY    API key (ytt_...). Create one at https://youtubetranscript.net/account/api-keys
  YTT_BASE_URL   API base URL. Default https://api.youtubetranscript.net
  YTT_TIMEOUT    Seconds for one API request. Default 60

Docs: https://youtubetranscript.net/mcp
`;

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  if (args.includes("--version") || args.includes("-v")) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }
  if (args.includes("--help") || args.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }
  if (args.includes("--http")) {
    // One bin, so `npx -y @youtubetranscript/mcp` resolves it; the HTTP entry starts on import.
    await import("./http.js");
    return;
  }

  const config = readConfig();
  if (!config.apiKey) {
    process.stderr.write(
      "[youtubetranscript-mcp] YTT_API_KEY is not set: tools will answer API_KEY_REQUIRED until it is.\n",
    );
  }
  const server = createServer({ apiKey: config.apiKey, baseUrl: config.baseUrl, timeout: config.timeout });
  await server.connect(new StdioServerTransport());
  process.stderr.write(`[youtubetranscript-mcp] ready (stdio, api ${config.baseUrl})\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`[youtubetranscript-mcp] fatal: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
  process.exit(1);
});
