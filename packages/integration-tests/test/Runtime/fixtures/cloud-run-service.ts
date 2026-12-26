// Runs the Cloud Run service bootstrap (Bun) on this machine: an HTTP program whose
// instance scope logs when it closes, so a test can send SIGTERM and see it.
import { bootstrap } from "@alchemy.run/gcp/Bootstrap/CloudRun";
import { HttpServer } from "alchemy/Http";
import { createContainerRuntimeContext } from "alchemy/Runtime/Process";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

const event = (message: string) => Effect.sync(() => console.log(message));

const host = createContainerRuntimeContext("GCP.Run.Service")("fixture");

const entrypoint = Effect.gen(function* () {
  yield* Effect.addFinalizer(() =>
    Effect.sleep("40 millis").pipe(Effect.andThen(event("instance finalized"))),
  );
  yield* host.run(
    Effect.gen(function* () {
      const server = yield* HttpServer;
      yield* server.serve(Effect.succeed(HttpServerResponse.text("ok")));
      yield* event("http ready");
      yield* Effect.never;
    }),
  );
  return { RuntimeContext: host };
});

await bootstrap(entrypoint);
