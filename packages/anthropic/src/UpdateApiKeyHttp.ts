import * as organizations from "@distilled.cloud/anthropic/organizations";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { bindAnthropicAdmin } from "./AnthropicBindings.ts";
import { UpdateApiKey, type UpdateApiKeyOptions } from "./UpdateApiKey.ts";

/**
 * HTTP implementation of {@link UpdateApiKey}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const updateApiKey = yield* Anthropic.UpdateApiKey();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.UpdateApiKeyHttp))
 * ```
 *
 * @layer
 * @product Organization
 * @provides Anthropic.UpdateApiKey
 */
export const UpdateApiKeyHttp = Layer.succeed(
  UpdateApiKey,
  Effect.fn("Anthropic.UpdateApiKey")(function* () {
    const auth = yield* bindAnthropicAdmin;
    return (apiKeyId: string, options: UpdateApiKeyOptions) =>
      auth.authorize(organizations.updateApiKey({ ...options, api_key_id: apiKeyId }));
  }),
);
