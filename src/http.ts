#!/usr/bin/env node
import { createServer as createHttpServer } from "node:http";
import { createHttpApp } from "./http-app.js";
import { readConfig } from "./config.js";

const config = readConfig();
const app = createHttpApp({ baseUrl: config.baseUrl, timeout: config.timeout });

const server = createHttpServer((req, res) => {
  void app(req, res);
});

server.listen(config.port, config.host, () => {
  process.stderr.write(
    `[youtubetranscript-mcp] Streamable HTTP on http://${config.host}:${config.port}/mcp (api ${config.baseUrl})\n`,
  );
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
