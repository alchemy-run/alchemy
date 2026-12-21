import * as Cloudflare from "@alchemy.run/cloudflare";
import { destroy } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

export const PushedRepo = Cloudflare.Artifacts.Repository("ArtifactsPushedRepo", {
  namespace: "alchemy-artifacts-push-test",
}).pipe(destroy());

/**
 * Hands out the remote `Cloudflare.Artifacts.PushRepository` gives it, so the
 * test can run `git` with it.
 */
export default class ArtifactsPushWorker extends Cloudflare.Worker<ArtifactsPushWorker>()(
  "ArtifactsPushWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const repo = yield* Cloudflare.Artifacts.PushRepository(PushedRepo);
    return {
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json(yield* repo.remote);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Cloudflare.Artifacts.PushRepositoryHttp)),
) {}
