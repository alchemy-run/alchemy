import { getDownloadURL } from "@distilled.cloud/depot/cache";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import { GetDownloadURL, type GetDownloadURLRequest } from "./GetDownloadURL.ts";

/** HTTP implementation of the GetDownloadURL binding. */
export const GetDownloadURLHttp = Layer.effect(
  GetDownloadURL,
  Effect.gen(function* () {
    const call = yield* getDownloadURL;
    return (entryType: string) =>
      Effect.succeed((request: GetDownloadURLRequest) =>
        call({ ...request, entryType: entryType }),
      );
  }),
).pipe(Layer.provide(FetchHttpClient.layer));
