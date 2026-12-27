import { Credentials } from "@distilled.cloud/azure";
import * as Output from "alchemy/Output";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as AzureBindings from "../AzureBindings.ts";
import type { Account } from "./Account.ts";
import { AIRole, GrantAIRole } from "./AIBindingHttp.ts";
import {
  AnthropicCreateMessage,
  AnthropicCreateMessageError,
  type AnthropicCreateMessageRequest,
  type AnthropicCreateMessageResponse,
} from "./AnthropicCreateMessage.ts";

const TAG = "Azure.CognitiveServices.AnthropicCreateMessage";

/**
 * The audience the models of other providers check. A token for
 * `https://cognitiveservices.azure.com`, which Azure OpenAI takes, is refused
 * whatever its roles.
 */
const SCOPE = "https://ai.azure.com/.default";

/** Every failure that is not an HTTP answer, with what it said. */
const failed = (cause: unknown) =>
  new AnthropicCreateMessageError({
    message: String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
  });

/** `POST /anthropic/v1/messages` on the account's host, as the host's identity. */
const createMessage = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const http = yield* HttpClient.HttpClient;

  return Effect.fn(TAG)(function* (host: string, { body, headers }: AnthropicCreateMessageRequest) {
    // Asked for on each request: the credentials keep a token until it expires.
    const token = yield* (yield* credentials).token(SCOPE);
    const response = yield* http.execute(
      HttpClientRequest.post(`https://${host}/anthropic/v1/messages`).pipe(
        HttpClientRequest.setHeaders({ "anthropic-version": "2023-06-01", ...headers }),
        HttpClientRequest.bearerToken(Redacted.value(token)),
        HttpClientRequest.bodyText(body, "application/json"),
      ),
    );
    return {
      status: response.status,
      headers: { ...response.headers } as Record<string, string>,
      body: Stream.mapError(response.stream, failed),
    } satisfies AnthropicCreateMessageResponse;
  }, Effect.mapError(failed));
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
