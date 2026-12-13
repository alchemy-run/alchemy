import type * as Api from "@distilled.cloud/depot/cache";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

export type GetDownloadURLRequest = Omit<Api.GetDownloadURLRequest, "entryType">;

export interface GetDownloadURL extends Binding.Service<
  GetDownloadURL,
  "Depot.Cache.GetDownloadURL",
  (
    entryType: string,
  ) => Effect.Effect<
    (
      request: GetDownloadURLRequest,
    ) => Effect.Effect<Api.GetDownloadURLResponse, Api.GetDownloadURLError, RuntimeContext>
  >
> {}

/**
 * Get the redacted signed download URL for a Depot cache entry. Provide
 * `GetDownloadURLHttp` with the Depot credentials that can read the cache.
 * Unwrap the URL inside the client that downloads the entry.
 *
 * ### Calling Depot
 * **Example:** Resolve the URL for a Turborepo cache entry
 * ```typescript
 * const getDownloadURL = yield* Depot.Cache.GetDownloadURL("turbo");
 * const { url } = yield* getDownloadURL({ key: "build-cache" });
 * ```
 *
 * @binding
 * @product Cache
 */
export const GetDownloadURL = Binding.Service<GetDownloadURL>("Depot.Cache.GetDownloadURL");
