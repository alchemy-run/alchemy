import { listImages } from "@distilled.cloud/depot/registry";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { ListImages, type ListImagesRequest } from "./ListImages.ts";

/** HTTP implementation of the ListImages binding. */
export const ListImagesHttp = Layer.effect(
  ListImages,
  Effect.gen(function* () {
    const call = yield* listImages;
    return (repository: string) =>
      Effect.succeed((request: ListImagesRequest) => call({ ...request, repository: repository }));
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
