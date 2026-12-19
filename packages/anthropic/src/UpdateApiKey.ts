import type * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

/** What to change on an API key. A field left out is unchanged. */
export interface UpdateApiKeyOptions {
  /** A new name for the key. */
  name?: string;
  /** `inactive` stops the key working; `active` turns it back on; `archived` is for good. */
  status?: "active" | "inactive" | "archived";
}

/**
 * Rename, deactivate or archive one of your organization's API keys from
 * your own code: turn a key off the moment it shows up in a leak report, or
 * retire keys past a certain age.
 *
 * The API cannot create a key or reveal one: keys are made in the Console.
 *
 * :::caution
 * The host is given the organization's Admin API key, bound into it as a
 * secret. An admin key can change every workspace and member of the
 * organization, and the API has no narrower one: bind this only into a host
 * you trust with that.
 * :::
 *
 * To delete an Admin API key itself, call `deleteAdminApiKey` from
 * `@distilled.cloud/anthropic/organizations` under `Anthropic.asAdmin`: a
 * key that removes admin keys is not something to leave bound in a host.
 *
 * ### Turning a key off
 * **Example:** Deactivate a leaked key
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const updateApiKey = yield* Anthropic.UpdateApiKey();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const url = new URL(request.url, "http://worker");
 *         const apiKeyId = url.searchParams.get("apiKeyId") ?? "";
 *         const key = yield* updateApiKey(apiKeyId, { status: "inactive" });
 *         return yield* HttpServerResponse.json({ status: key.status });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.UpdateApiKeyHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Organization
 */
export interface UpdateApiKey extends Binding.Service<
  UpdateApiKey,
  "Anthropic.UpdateApiKey",
  () => Effect.Effect<
    (
      apiKeyId: string,
      options: UpdateApiKeyOptions,
    ) => Effect.Effect<organizations.ApiKey, organizations.UpdateApiKeyError, RuntimeContext>
  >
> {}

export const UpdateApiKey = Binding.Service<UpdateApiKey>("Anthropic.UpdateApiKey");
