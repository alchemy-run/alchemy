import * as AI from "@alchemy.run/ai";
import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { HarnessLive } from "@alchemy.run/nanocode";
import { DurableObjectStorage } from "@alchemy.run/nanocode/Cloudflare";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import { artClient, draw, Viewer, CodeViewerLive, Vision, vision } from "./Vision.ts";
import VisionMcp from "./VisionMcp.ts";

const ArtLive = Layer.unwrap(
  Effect.map(Cloudflare.Workers.Fetch(VisionMcp), (fetch) =>
    artClient(
      Layer.effect(
        HttpClient.HttpClient,
        Effect.map(Effect.context<RuntimeContext>(), (context) =>
          HttpClient.make((request) =>
            fetch(request).pipe(
              Effect.mapError(
                (cause) =>
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, cause }),
                  }),
              ),
              Effect.provideContext(context),
            ),
          ),
        ),
      ),
    ),
  ),
).pipe(Layer.provide(Cloudflare.Workers.FetchBinding));

const Sessions = AICloudflare.DurableObjectSessions(
  CodeViewerLive.pipe(
    Layer.provide(
      Layer.mergeAll(
        HarnessLive.pipe(Layer.provide(DurableObjectStorage())),
        AI.DefaultModel(Vision).pipe(Layer.provideMerge(vision(draw))),
        ArtLive,
      ),
    ),
  ),
);

export default class VisionWorker extends Cloudflare.Worker<VisionWorker>()(
  "VisionWorker",
  { main: import.meta.url },
  Effect.gen(function* () {
    const viewer = yield* Viewer;
    return {
      fetch: Effect.gen(function* () {
        const owners = yield* Effect.forEach(
          ["first", "second"],
          (key) =>
            viewer
              .get(key)
              .prompt("Which session drew this?", { requestId: "draw" })
              .pipe(Effect.map((reply) => reply.text)),
          { concurrency: "unbounded" },
        );
        return yield* HttpServerResponse.json(owners);
      }).pipe(Effect.orDie),
    };
  }).pipe(Effect.provide(Sessions)),
) {}
