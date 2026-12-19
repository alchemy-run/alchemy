import * as Bunny from "@alchemy.run/bunny";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import path from "pathe";
import { Images, repository } from "./images.ts";

/** An async application: `main` is a complete server, bundled as it is. */
export const asyncApp = (greeting: string) =>
  Effect.gen(function* () {
    const repo = yield* repository("async-app");
    return yield* Bunny.Containers.Application("AsyncApp", {
      main: path.resolve(import.meta.dirname, "async-server.ts"),
      registry: Images,
      push: { repository: repo },
      env: { GREETING: greeting, API_KEY: Redacted.make("async-secret") },
    });
  });

export type AsyncEnv = Bunny.Containers.InferEnv<ReturnType<typeof asyncApp>>;
