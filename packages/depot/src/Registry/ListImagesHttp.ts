import { listImages } from "@distilled.cloud/depot/registry";
import type { Output } from "alchemy/Output";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { bindString } from "../internal/bind-string.ts";
import { ListImages, type ListImagesRequest } from "./ListImages.ts";

/** HTTP implementation of the ListImages binding. */
export const ListImagesHttp = Layer.effect(
  ListImages,
  Effect.gen(function* () {
    const call = yield* listImages;
    return (repository: string | Output<string, RuntimeContext>) =>
      bindString(repository).pipe(
        Effect.map(
          (id) => (request: ListImagesRequest) =>
            id.pipe(Effect.flatMap((repository) => call({ ...request, repository }))),
        ),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
