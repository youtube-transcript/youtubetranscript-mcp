// Starts the built stdio server (no API key, no network) and checks tools/list.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const EXPECTED = [
  "create_batch",
  "download_transcript",
  "export_batch",
  "get_batch",
  "get_transcript",
  "get_usage",
  "get_video_info",
  "list_transcripts",
];

const env = { ...process.env, YTT_BASE_URL: "http://127.0.0.1:9" };
delete env.YTT_API_KEY;

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [new URL("../dist/stdio.js", import.meta.url).pathname],
  env,
  stderr: "pipe",
});
const client = new Client({ name: "smoke", version: "0.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
if (JSON.stringify(names) !== JSON.stringify(EXPECTED)) {
  throw new Error(`unexpected tools: ${names.join(", ")}`);
}

// Without a key a call must answer API_KEY_REQUIRED and never touch the network.
const result = await client.callTool({ name: "get_usage", arguments: {} });
const text = result.content?.[0]?.text ?? "";
if (!result.isError || !text.includes("API_KEY_REQUIRED")) {
  throw new Error(`expected API_KEY_REQUIRED, got: ${text}`);
}

await client.close();
console.log(`stdio smoke ok: ${names.length} tools listed (${names.join(", ")})`);
