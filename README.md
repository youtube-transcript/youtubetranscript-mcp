# @youtubetranscript/mcp

[![npm](https://img.shields.io/npm/v/@youtubetranscript/mcp)](https://www.npmjs.com/package/@youtubetranscript/mcp) [![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

MCP server for [YouTubeTranscript.net](https://youtubetranscript.net/): let Claude, Cursor, VS Code, ChatGPT and any other MCP client [search YouTube](https://youtubetranscript.net/youtube-video-search), get [YouTube transcripts](https://youtubetranscript.net/) with timestamps, [transcribe videos that have no captions](https://youtubetranscript.net/youtube-video-transcription), run [playlist and channel batches](https://youtubetranscript.net/bulk), and read your transcript library. Setup guide: [YouTube MCP Server](https://youtubetranscript.net/mcp).

- Runs locally over **stdio** (`npx -y @youtubetranscript/mcp`) or remotely over **Streamable HTTP** (`https://mcp.youtubetranscript.net/mcp`).
- A thin wrapper over the public [REST API](https://youtubetranscript.net/api): every tool maps to one API endpoint. No AI features.
- Your API key is yours: the remote server takes it from each request's headers, forwards it to the API, and stores nothing.
- Node 18+. Two dependencies: `@modelcontextprotocol/sdk` and `zod`.

## Get an API key

Create a key at <https://youtubetranscript.net/account/api-keys> (it starts with `ytt_`). Creating a key needs a [subscription or a credit pack](https://youtubetranscript.net/pricing). Tool calls spend the same credits as the website. See [Credits](#credits).

## Install

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings → Developer → Edit Config), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "youtubetranscript": {
      "command": "npx",
      "args": ["-y", "@youtubetranscript/mcp"],
      "env": { "YTT_API_KEY": "ytt_..." }
    }
  }
}
```

### Claude Code

```sh
claude mcp add youtubetranscript --env YTT_API_KEY=ytt_... -- npx -y @youtubetranscript/mcp
```

Or use the remote server:

```sh
claude mcp add --transport http youtubetranscript https://mcp.youtubetranscript.net/mcp \
  --header "Authorization: Bearer ytt_..."
```

### Cursor

Add this to `~/.cursor/mcp.json` (or `.cursor/mcp.json` in a project):

```json
{
  "mcpServers": {
    "youtubetranscript": {
      "command": "npx",
      "args": ["-y", "@youtubetranscript/mcp"],
      "env": { "YTT_API_KEY": "ytt_..." }
    }
  }
}
```

Remote instead of local:

```json
{
  "mcpServers": {
    "youtubetranscript": {
      "url": "https://mcp.youtubetranscript.net/mcp",
      "headers": { "Authorization": "Bearer ytt_..." }
    }
  }
}
```

### VS Code

Add this to `.vscode/mcp.json`. VS Code asks for the key once and keeps it out of the file:

```json
{
  "inputs": [
    { "type": "promptString", "id": "ytt-key", "description": "YouTubeTranscript.net API key", "password": true }
  ],
  "servers": {
    "youtubetranscript": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@youtubetranscript/mcp"],
      "env": { "YTT_API_KEY": "${input:ytt-key}" }
    }
  }
}
```

### ChatGPT, Claude.ai and other remote connectors

Use the remote URL:

```
https://mcp.youtubetranscript.net/mcp
```

The server authenticates with an API key, sent as `Authorization: Bearer ytt_...` (or `X-API-Key: ytt_...`) on every request. It does not offer OAuth sign-in. In a connector or client that lets you set a request header, add the key there; a client that only offers OAuth can not connect to the remote server, so use the stdio setup above instead.

### Any other MCP client

Run `npx -y @youtubetranscript/mcp` as a stdio server with `YTT_API_KEY` in its environment, or point the client at the remote URL with the `Authorization` header.

## Tools

| Tool | What it does | API endpoint | Credits |
|---|---|---|---|
| `get_transcript` | Get a video's transcript and wait for it. Text with `[m:ss]` timestamps (default) or JSON segments. Resumable with `job_id`. | `POST /v1/transcript`, then `GET /v1/transcript/job/{id}` | **Yes**, by video length. Free if the video is already in your library. |
| `search_youtube` | Find videos, channels or playlists by date, length, views or captions, or search inside one channel, like [YouTube Video Search](https://youtubetranscript.net/youtube-video-search). | `GET /v1/search` | No |
| `get_video_info` | Title, channel, length, chapters and caption languages. | `GET /v1/transcript/info` | No |
| `list_transcripts` | Search and page through your saved transcripts. | `GET /v1/library/transcripts` | No |
| `download_transcript` | Read a saved transcript as `txt`, `srt`, `vtt`, `json` or `md` (the same files as the [YouTube Subtitle Downloader](https://youtubetranscript.net/youtube-subtitle-downloader)). | `GET /v1/library/transcripts/youtube/{id}/download` | No |
| `create_batch` | Transcribe many videos, a playlist or a channel, like the [Bulk YouTube Transcript Extractor](https://youtubetranscript.net/bulk). Needs a subscription or a credit pack. | `POST /v1/batch` | **Yes**, per video when it finishes. Failed videos are not charged. |
| `get_batch` | Status of a batch and a page of its videos. | `GET /v1/batch/{id}` | No |
| `export_batch` | A batch's transcripts as one `csv`, `md`, `txt`, `json`, `srt` or `vtt` file, or a `report` of how each video went. | `GET /v1/batch/{id}/export` | No |
| `get_usage` | Credits, free credits left today, batch and concurrency limits. | `GET /v1/usage` | No |

Read-only tools carry `readOnlyHint: true`. `get_transcript` is not read-only (it spends credits and saves to your library) but is idempotent: asking for the same video again is free. `create_batch` is not idempotent: every call starts a new batch.

### Long transcripts

A transcript can be far larger than a model's context window, so `get_transcript`, `download_transcript` and `export_batch` return at most `max_chars` characters (default 60,000, up to 200,000) per call. Each result says what part it holds and, when there is more, which `offset` to pass next. Asking again for a video already in your library is free, so paging costs nothing. For `get_transcript` with `format: "json"`, `offset` counts segments.

### Languages

`language` is a comma-separated priority list: a caption language (`en`, `pt-BR`), `auto` (the video's own captions in any language), `asr` ([speech-to-text](https://youtubetranscript.net/youtube-video-transcription) when there are no captions) or `asr-<code>` (speech-to-text in that language). The default is `auto`. Use `get_video_info` first to see which caption languages a video has.

## Credits

The API charges credits only in these places:

- `get_transcript`: priced by video length, the same as on the website ([pricing](https://youtubetranscript.net/pricing)). A video that costs more than **10 credits** is refused with `CREDITS_CONFIRMATION_REQUIRED` until you agree; the tool tells the agent to ask you and then call again with `confirm_credits: true`. A video already in your library is free, and the transcript is saved to it.
- `create_batch`: each video is charged when it finishes. Failed videos are not charged. Batches need a subscription or a credit pack; `get_usage` shows `batch.itemsPerJob`, which is `0` until you have either.

Everything else (search, video info, library, downloads, batch status and export, usage) costs no credits. Waiting on a job (`get_transcript` with `job_id`) costs nothing either.

API keys need a subscription or a credit pack; without one a key is paused and the API answers 402 `UPGRADE_REQUIRED`. Each day's free credits are spent first; `get_usage` shows how many are left and when they reset. When credits run out, the API answers `INSUFFICIENT_CREDITS` and the tool says how many were needed and how many you have.

## Errors

Failures come back as MCP tool errors (`isError: true`) whose text starts with the API's stable error code and says what to do next:

| Code | Meaning |
|---|---|
| `API_KEY_REQUIRED`, `INVALID_API_KEY` | No key, or an unknown or revoked one. |
| `INSUFFICIENT_CREDITS` | Not enough credits (the text shows required and available). |
| `CREDITS_CONFIRMATION_REQUIRED` | The video costs more than 10 credits; ask the user, then pass `confirm_credits: true`. |
| `NO_TRANSCRIPT` | The video has no transcript (or it is not in your library, for downloads). |
| `LANGUAGE_NOT_AVAILABLE` | The language is missing; the text lists `availableLanguages`. |
| `INVALID_VIDEO`, `INVALID_REQUEST` | The link, id or arguments are wrong. |
| `RATE_LIMITED` | Too many requests; the text says how long to wait. |
| `TIMEOUT`, `NETWORK_ERROR` | The API did not answer. Safe to try again. |

`429`, `5xx` and network failures are retried automatically (twice) for requests that are safe to repeat. `get_transcript` sends an `Idempotency-Key`, so a retry never charges twice. `create_batch` is never retried automatically.

## Configuration

| Variable | Default | Meaning |
|---|---|---|
| `YTT_API_KEY` | none | Your API key (stdio). The server starts without one, but every tool call answers `API_KEY_REQUIRED`. |
| `YTT_BASE_URL` | `https://api.youtubetranscript.net` | API base URL. |
| `YTT_TIMEOUT` | `60` | Seconds for one API request. |
| `PORT` | `8788` | HTTP server only: port to listen on. |
| `HOST` | `0.0.0.0` | HTTP server only: address to listen on. |

## Run the remote server yourself

The HTTP server is stateless: `POST /mcp` (Streamable HTTP, JSON responses) and `GET /healthz`. Each request must carry `Authorization: Bearer ytt_...` or `X-API-Key: ytt_...`; the server builds a fresh MCP server for that request with that key and forwards it to the API. Nothing is stored and no key is configured on the server.

```sh
docker build -t youtubetranscript-mcp .
docker run --rm -p 8788:8788 youtubetranscript-mcp
curl http://localhost:8788/healthz
```

Without Docker: `npx -y @youtubetranscript/mcp --http`.

## Development

```sh
npm install
npm run typecheck
npm test            # unit tests with a mocked fetch, no network
npm run build       # dist/
npm run smoke       # builds, starts the stdio server, checks tools/list
```

## Links

- Website: [YouTubeTranscript.net](https://youtubetranscript.net/), a free [YouTube transcript generator](https://youtubetranscript.net/)
- MCP setup guide: [YouTube MCP Server](https://youtubetranscript.net/mcp)
- REST API: [YouTube Transcript API](https://youtubetranscript.net/api) and the [developer guide](https://youtube-transcript.github.io/)
- API keys: <https://youtubetranscript.net/account/api-keys>
- Pricing: [free daily credits, subscriptions and credit packs](https://youtubetranscript.net/pricing)
- Agent Skills: [YouTube Agent Skills](https://youtubetranscript.net/skills) ([GitHub](https://github.com/youtube-transcript/youtube-skills), [ClawHub](https://clawhub.ai/youtube-transcript/skills/youtube-transcript))
- Tools on the website: [YouTube to Text](https://youtubetranscript.net/youtube-to-text), [YouTube Subtitle Downloader](https://youtubetranscript.net/youtube-subtitle-downloader), [YouTube Shorts Transcript](https://youtubetranscript.net/youtube-shorts-transcript), [YouTube Video Transcription](https://youtubetranscript.net/youtube-video-transcription), [Bulk YouTube Transcript Extractor](https://youtubetranscript.net/bulk), [YouTube Video Search](https://youtubetranscript.net/youtube-video-search), [YouTube Channel ID Finder](https://youtubetranscript.net/youtube-channel-id-finder)
- SDKs: [TypeScript](https://www.npmjs.com/package/@youtubetranscript/node) ([GitHub](https://github.com/youtube-transcript/youtubetranscript-js)), [Python](https://github.com/youtube-transcript/youtubetranscript-python), [Go](https://github.com/youtube-transcript/youtubetranscript-go), [Rust](https://github.com/youtube-transcript/youtubetranscript-rust), [Ruby](https://github.com/youtube-transcript/youtubetranscript-ruby), [PHP](https://github.com/youtube-transcript/youtubetranscript-php), [Java](https://github.com/youtube-transcript/youtubetranscript-java), [.NET](https://github.com/youtube-transcript/youtubetranscript-dotnet), [Elixir](https://github.com/youtube-transcript/youtubetranscript-elixir)
- About: [YouTubeTranscript.net](https://youtubetranscript.net/about)

## License

MIT
