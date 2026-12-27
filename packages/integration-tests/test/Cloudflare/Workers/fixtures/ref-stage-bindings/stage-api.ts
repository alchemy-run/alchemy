import * as Cloudflare from "@alchemy.run/cloudflare";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { liveStage, StageApi } from "./resources.ts";

/**
 * Outside the live stage it also binds itself in the live stage: a ref with
 * the host's own logical id, which must not be taken for the host.
 */
export default StageApi.make(
  { main: import.meta.url, build: { output: { sourcemap: false } } },
  Effect.gen(function* () {
    const { stage } = yield* Stack;
    const peer = stage.endsWith("-live")
      ? undefined
      : yield* Cloudflare.Workers.bindWorker(
          yield* Cloudflare.Worker.ref(StageApi, { stage: liveStage(stage) }),
        );
    return {
      stage: () => Effect.succeed(stage),
      fetch: Effect.gen(function* () {
        return yield* HttpServerResponse.json({
          stage,
          peer: peer ? yield* peer.stage() : null,
        });
      }).pipe(Effect.orDie),
    };
  }),
);
