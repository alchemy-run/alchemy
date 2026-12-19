import type * as credentialbroker from "@distilled.cloud/aws/credentialbroker";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Redacted from "effect/Redacted";
import type { CredentialProvider } from "./CredentialProvider.ts";

export interface GetApiKeyResponse {
  /** The API key the provider holds. Unwrap it with `Redacted.value`. */
  apiKey: Redacted.Redacted<string>;
}

/**
 * Runtime binding for `credentialbroker:GetApiKey`.
 *
 * Bind it to an API key `CredentialProvider` to get a callable that returns
 * the provider's key. The function is granted `credentialbroker:GetApiKey` on
 * the provider. The broker reads the key from the provider's Secrets Manager
 * secret with the caller's own permissions, so the function is also granted
 * `secretsmanager:GetSecretValue` on that one secret, for requests made
 * through the broker only (`aws:CalledVia`): it can't read the secret
 * directly. Provide the implementation with
 * `Effect.provide(AWS.CredentialBroker.GetApiKeyHttp)`.
 *
 * ### Reading API Keys
 * **Example:** Call an API with a brokered key
 * ```typescript
 * export default ApiFunction.make(
 *   { main: import.meta.url, functionUrl: true },
 *   Effect.gen(function* () {
 *     const pool = yield* AWS.CredentialBroker.CredentialProviderPool("Credentials");
 *     const openai = yield* AWS.CredentialBroker.CredentialProvider("OpenAI", {
 *       credentialProviderPoolId: pool.credentialProviderPoolId,
 *       apiKey: Redacted.make("sk-..."),
 *     });
 *     // init: bind the operation to the provider
 *     const getApiKey = yield* AWS.CredentialBroker.GetApiKey(openai);
 *
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime: the key comes back Redacted
 *         const { apiKey } = yield* getApiKey();
 *         const response = yield* HttpClient.get("https://api.openai.com/v1/models", {
 *           headers: { authorization: `Bearer ${Redacted.value(apiKey)}` },
 *         });
 *         return HttpServerResponse.text(String(response.status));
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(AWS.CredentialBroker.GetApiKeyHttp)),
 * );
 * ```
 *
 * @binding
 */
export interface GetApiKey extends Binding.Service<
  GetApiKey,
  "AWS.CredentialBroker.GetApiKey",
  (
    provider: CredentialProvider,
  ) => Effect.Effect<
    () => Effect.Effect<GetApiKeyResponse, credentialbroker.GetApiKeyError, RuntimeContext>
  >
> {}

export const GetApiKey = Binding.Service<GetApiKey>("AWS.CredentialBroker.GetApiKey");
