import { listBuilds } from "@distilled.cloud/depot/builds";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ListBuilds, type ListBuildsRequest } from "./ListBuilds.ts";

/** HTTP implementation of the ListBuilds binding. */
export const ListBuildsHttp = Layer.effect(
  ListBuilds,
  Effect.gen(function* () {
    const call = yield* listBuilds;
    return (projectId: string) =>
      Effect.succeed((request: ListBuildsRequest) => call({ ...request, projectId: projectId }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
