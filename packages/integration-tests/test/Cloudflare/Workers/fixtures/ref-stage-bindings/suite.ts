import * as Cloudflare from "@alchemy.run/cloudflare";
import { expect } from "@alchemy.run/test";
import type { ScratchStack } from "@alchemy.run/test/Core";
import * as Deploy from "alchemy/Deploy";
import * as Destroy from "alchemy/Destroy";
import { Stack } from "alchemy/Stack";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import Reader from "./reader.ts";
import { Cache, Content, Database, liveStage, StageApi } from "./resources.ts";
import StageApiLive from "./stage-api.ts";

const getJson = (url: string) =>
  HttpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.json),
  );

const poll = Schedule.max([Schedule.spaced("3 seconds"), Schedule.recurs(20)]);

/**
 * Deploy the same resources to two stages of one stack, then a Worker in the
 * first stage that binds both. Shared by the live and the local suite.
 */
export const refStageBindings = (
  scratch: ScratchStack<Layer.Success<ReturnType<typeof Cloudflare.providers>>>,
  options: { dev: boolean },
) =>
  Effect.gen(function* () {
    const resources = Effect.gen(function* () {
      yield* Content;
      yield* Cache;
      yield* Database;
      const api = yield* StageApi;
      return { url: api.url };
    }).pipe(Effect.provide(StageApiLive));

    const live = {
      stage: liveStage(scratch.stage),
      dev: options.dev,
      stack: Stack(
        scratch.name,
        { providers: Layer.fresh(Cloudflare.providers()), state: scratch.state },
        resources,
      ),
    };

    yield* scratch.destroy();
    yield* Destroy.destroy(live);

    yield* Effect.gen(function* () {
      yield* Deploy.deploy(live);
      const own = yield* scratch.deploy(
        Effect.gen(function* () {
          const api = yield* StageApi;
          const reader = yield* Reader;
          return { api: api.url, reader: reader.url };
        }).pipe(Effect.provide(StageApiLive)),
      );

      const stages = [scratch.stage, live.stage];
      const expected = {
        r2: ["own", "live"],
        kv: [["own"], ["live"]],
        d1: [["own"], ["live"]],
        rpc: stages,
        fetch: stages,
      };
      const body = yield* getJson(own.reader!).pipe(
        Effect.repeat({
          // KV lists lag the writes before them.
          until: (body) => (body as typeof expected).kv.every((keys) => keys.length > 0),
          schedule: poll,
        }),
        Effect.retry(poll),
      );
      expect(body).toEqual(expected);

      expect(yield* getJson(own.api!).pipe(Effect.retry(poll))).toEqual({
        stage: scratch.stage,
        peer: live.stage,
      });
    }).pipe(
      Effect.ensuring(scratch.destroy().pipe(Effect.andThen(Destroy.destroy(live)), Effect.orDie)),
    );
  });
