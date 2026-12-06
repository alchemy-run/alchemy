import { listRuns } from "@distilled.cloud/depot/ci";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ListRuns, type ListRunsRequest } from "./ListRuns.ts";

/** HTTP implementation of the ListRuns binding. */
export const ListRunsHttp = Layer.effect(
  ListRuns,
  Effect.gen(function* () {
    const call = yield* listRuns;
    return (repository: string) =>
      Effect.succeed((request: ListRunsRequest) => call({ ...request, repo: repository }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
