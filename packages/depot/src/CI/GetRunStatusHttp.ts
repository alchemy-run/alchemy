import { getRunStatus } from "@distilled.cloud/depot/ci";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GetRunStatus } from "./GetRunStatus.ts";

/** HTTP implementation of the GetRunStatus binding. */
export const GetRunStatusHttp = Layer.effect(
  GetRunStatus,
  Effect.gen(function* () {
    const call = yield* getRunStatus;
    return (runId: string) => Effect.succeed(() => call({ runId: runId }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
