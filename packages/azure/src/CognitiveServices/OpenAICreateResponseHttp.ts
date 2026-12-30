import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AzureBindings from "../AzureBindings.ts";
import type { Account } from "./Account.ts";
import { GrantOpenAIRoles, openAIHostOf, OpenAIRole } from "./OpenAIBindingHttp.ts";
import {
  OpenAICreateResponse,
  OpenAICreateResponseError,
  type OpenAICreateResponseRequest,
} from "./OpenAICreateResponse.ts";
import { postProviderApi } from "./ProviderApiHttp.ts";

const TAG = "Azure.CognitiveServices.OpenAICreateResponse";

const createResponse = postProviderApi({
  tag: TAG,
  path: "/openai/v1/responses",
  scope: "https://cognitiveservices.azure.com/.default",
  failed: (message) => new OpenAICreateResponseError({ message }),
});

/**
 * HTTP implementation of {@link OpenAICreateResponse}. Assigns the custom
 * `AzureOpenAIResponseWriteRole` on the account.
 *
 * @layer
 * @provides Azure.CognitiveServices.OpenAICreateResponse
 */
export const OpenAICreateResponseHttp = Layer.effect(
  OpenAICreateResponse,
  Effect.gen(function* () {
    const grant = yield* GrantOpenAIRoles;
    const send = yield* AzureBindings.withCredentials(createResponse);

    return Effect.fn(function* (account: Account) {
      yield* grant(TAG, account, [OpenAIRole.ResponseWrite]);
      const host = yield* openAIHostOf(account);
      return (request: OpenAICreateResponseRequest) =>
        Effect.flatMap(host, (name) => send(name, request));
    });
  }),
);
