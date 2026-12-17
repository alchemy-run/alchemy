import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Gateway } from "./gateway.ts";

/** Lists `Gateway` but provides no Layer implementing it, so its deploy fails. */
export class Unimplemented extends Cloudflare.Worker<Unimplemented>()("Unimplemented", {
  entrypoints: [Gateway],
}) {}

export default Unimplemented.make(
  { main: import.meta.url },
  Effect.succeed({ fetch: Effect.succeed(HttpServerResponse.text("up")) }),
);
