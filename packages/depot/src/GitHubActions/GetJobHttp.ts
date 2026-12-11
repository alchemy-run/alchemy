import { getGithubActionsJob } from "@distilled.cloud/depot/github-actions";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { GetJob, type GetJobRequest } from "./GetJob.ts";

/** HTTP implementation of the GetJob binding. */
export const GetJobHttp = Layer.effect(
  GetJob,
  Effect.gen(function* () {
    const call = yield* getGithubActionsJob;
    return (repository: string | Output<string, RuntimeContext>) =>
      bindString(repository).pipe(
        Effect.map(
          (repo) => (request: GetJobRequest) =>
            repo.pipe(Effect.flatMap((repository) => call({ ...request, repository }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
