import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as AzureBindings from "../AzureBindings.ts";
import type { Account } from "./Account.ts";
import { AIRole, GrantAIRole } from "./AIBindingHttp.ts";
import {
  AnthropicCreateMessage,
  AnthropicCreateMessageError,
  type AnthropicCreateMessageRequest,
} from "./AnthropicCreateMessage.ts";
import { postProviderApi } from "./ProviderApiHttp.ts";

const TAG = "Azure.CognitiveServices.AnthropicCreateMessage";

const createMessage = postProviderApi({
  tag: TAG,
  path: "/anthropic/v1/messages",
  // A token for `https://cognitiveservices.azure.com`, which Azure OpenAI
  // takes, is refused whatever its roles.
  scope: "https://ai.azure.com/.default",
  headers: { "anthropic-version": "2023-06-01" },
  failed: (message) => new AnthropicCreateMessageError({ message }),
});

/**
 * HTTP implementation of {@link AnthropicCreateMessage}. Assigns the custom
 * `AzureAIProvidersInvokeRole` on the account.
 *
 * @layer
 * @provides Azure.CognitiveServices.AnthropicCreateMessage
 */
export const AnthropicCreateMessageHttp = Layer.effect(
  AnthropicCreateMessage,
  Effect.gen(function* () {
    const grant = yield* GrantAIRole;
    const send = yield* AzureBindings.withCredentials(createMessage);

    return Effect.fn(function* (account: Account) {
      yield* grant(TAG, account, account.accountId, AIRole.ProvidersInvoke);
      // Entra ID tokens only work on the account's own subdomain.
      const host = yield* Output.interpolate`${account.customSubDomainName}.services.ai.azure.com`;
      return (request: AnthropicCreateMessageRequest) =>
        Effect.flatMap(host, (name) => send(name, request));
    });
  }),
);
