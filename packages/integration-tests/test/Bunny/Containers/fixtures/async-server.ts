// An ordinary Node server: no Effect, no Alchemy at runtime. It listens on
// `PORT` and reads its configuration from the environment.
import { createServer } from "node:http";
import type { AsyncEnv } from "./async-app.ts";

const env = process.env as Partial<AsyncEnv>;

createServer((_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ runtime: "async", greeting: env.GREETING, apiKey: env.API_KEY }));
}).listen(Number(process.env.PORT ?? 8080), "0.0.0.0");
