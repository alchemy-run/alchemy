/**
 * A gateway as the program of any host that runs a process and serves HTTP
 * (a Fly Service, an ECS Service, a container): the host's own bootstrap
 * runs it, with the services and the HTTP server it gives every program.
 *
 * A gateway host Layer declares its resource with a `main` whose default
 * export is {@link gateway} over the sandbox's program.
 */
import * as Effect from "effect/Effect";
import * as Http from "../Http.ts";
import { serve } from "./Serve.ts";

/**
 * `entrypoint` (the sandbox's program) as a gateway, in the shape a process
 * bootstrap resolves: an instance whose `RuntimeContext.exports.program`
 * serves it.
 */
export const gateway = (entrypoint: unknown) =>
  Effect.succeed({
    RuntimeContext: {
      exports: Effect.succeed({
        program: Effect.gen(function* () {
          yield* Http.serve(yield* serve(entrypoint));
          return yield* Effect.never;
        }),
      }),
    },
  });
