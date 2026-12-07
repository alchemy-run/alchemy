import { listRuns } from "@distilled.cloud/depot/ci";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { ListRuns, type ListRunsRequest } from "./ListRuns.ts";

/** HTTP implementation of the ListRuns binding. */
export const ListRunsHttp = Layer.effect(
  ListRuns,
  Effect.gen(function* () {
    const call = yield* listRuns;
    return (repository: string | Output<string, RuntimeContext>) =>
      bindString(repository).pipe(
        Effect.map(
          (repo) => (request: ListRunsRequest) =>
            repo.pipe(Effect.flatMap((repository) => call({ ...request, repo: repository }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
