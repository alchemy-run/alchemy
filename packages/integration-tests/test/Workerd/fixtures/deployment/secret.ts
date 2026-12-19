import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Redacted from "effect/Redacted";
import { Pool } from "./pool.ts";

/** A deployment with a secret, which workerd can't serve: its deploy is refused. */
export default class SecretDeployment extends Workerd.Worker<SecretDeployment>()(
  "SecretDeployment",
  {
    main: import.meta.url,
    deployment: true,
    env: { TOKEN: Redacted.make("not-a-real-token") },
  },
  Effect.gen(function* () {
    return { fetch: Effect.succeed(HttpServerResponse.text("never served")) };
  }).pipe(Effect.provide(Pool)),
) {}
