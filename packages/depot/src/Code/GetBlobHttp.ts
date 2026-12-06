import { getBlob } from "@distilled.cloud/depot/code";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GetBlob, type GetBlobRequest } from "./GetBlob.ts";

/** HTTP implementation of the GetBlob binding. */
export const GetBlobHttp = Layer.effect(
  GetBlob,
  Effect.gen(function* () {
    const call = yield* getBlob;
    return (repositoryId: string) =>
      Effect.succeed((request: GetBlobRequest) => call({ ...request, repositoryId: repositoryId }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
