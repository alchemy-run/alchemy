import { getGithubActionsJob } from "@distilled.cloud/depot/github-actions";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GetJob, type GetJobRequest } from "./GetJob.ts";

/** HTTP implementation of the GetJob binding. */
export const GetJobHttp = Layer.effect(
  GetJob,
  Effect.gen(function* () {
    const call = yield* getGithubActionsJob;
    return (repository: string) =>
      Effect.succeed((request: GetJobRequest) => call({ ...request, repository: repository }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
