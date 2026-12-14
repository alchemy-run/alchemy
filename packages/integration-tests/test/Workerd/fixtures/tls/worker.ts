import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { Pool } from "./pool.ts";

export default class TlsWorker extends Workerd.Worker<TlsWorker>()(
  "TlsWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text("over tls")) };
  }).pipe(Effect.provide(Pool)),
) {}
