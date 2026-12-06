import { watchSession } from "@distilled.cloud/depot/agents";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { WatchSession, type WatchSessionRequest } from "./WatchSession.ts";

/** HTTP implementation of the WatchSession binding. */
export const WatchSessionHttp = Layer.effect(
  WatchSession,
  Effect.gen(function* () {
    const call = yield* watchSession;
    return (sessionId: string) =>
      Effect.succeed((request: WatchSessionRequest) =>
        call.stream({ ...request, sessionId: sessionId }),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
