import { listBuilds } from "@distilled.cloud/depot/builds";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { ListBuilds, type ListBuildsRequest } from "./ListBuilds.ts";

/** HTTP implementation of the ListBuilds binding. */
export const ListBuildsHttp = Layer.effect(
  ListBuilds,
  Effect.gen(function* () {
    const call = yield* listBuilds;
    return (projectId: string | Output<string, RuntimeContext>) =>
      bindString(projectId).pipe(
        Effect.map(
          (id) => (request: ListBuildsRequest) =>
            id.pipe(Effect.flatMap((projectId) => call({ ...request, projectId }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
