import process from "node:process";
// A script written the way bunny.net's docs show: it registers itself with
// the SDK and has no default export. The SDK import stays an import in the
// bundle; the runtime resolves it.
import * as BunnySDK from "@bunny.net/edgescript-sdk";

BunnySDK.net.http.serve(async (request: Request) =>
  Response.json(
    { shape: "sdk", greeting: process.env.GREETING ?? null, method: request.method },
    { headers: { "cache-control": "no-store" } },
  ),
);
