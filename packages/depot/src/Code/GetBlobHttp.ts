import { getBlob } from "@distilled.cloud/depot/code";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { GetBlob, type GetBlobRequest } from "./GetBlob.ts";

/** HTTP implementation of the GetBlob binding. */
export const GetBlobHttp = Layer.effect(
  GetBlob,
  Effect.gen(function* () {
    const call = yield* getBlob;
    return (repositoryId: string | Output<string, RuntimeContext>) =>
      bindString(repositoryId).pipe(
        Effect.map(
          (id) => (request: GetBlobRequest) =>
            id.pipe(Effect.flatMap((repositoryId) => call({ ...request, repositoryId }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
