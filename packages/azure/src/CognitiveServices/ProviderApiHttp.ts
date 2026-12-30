import { Credentials } from "@distilled.cloud/azure";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";

/**
 * Shared scaffolding for the APIs of model providers that a Microsoft Foundry
 * account answers: Anthropic's Messages and OpenAI's Responses.
 *
 * NOT exported from `index.ts`.
 */

/** A request's JSON as the provider's client writes it, and the provider's own headers. */
interface ProviderApiRequest {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * `POST {path}` on an account's host, as the host's identity. The response
 * comes back whatever its status, and `failed` is every failure that is not
 * one, with what it said.
 */
export const postProviderApi = <E>(options: {
  /** Fully-qualified binding tag, e.g. `Azure.CognitiveServices.OpenAICreateResponse`. */
  readonly tag: string;
  readonly path: string;
  /** The audience the API checks, which another of the account's may not. */
  readonly scope: string;
  /** Headers of every request, which its own win over. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly failed: (message: string) => E;
}) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const http = yield* HttpClient.HttpClient;
    const failed = (cause: unknown) =>
      options.failed(
        String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
      );

    return Effect.fn(options.tag)(function* (host: string, { body, headers }: ProviderApiRequest) {
      // Asked for on each request: the credentials keep a token until it expires.
      const token = yield* (yield* credentials).token(options.scope);
      const response = yield* http.execute(
        HttpClientRequest.post(`https://${host}${options.path}`).pipe(
          HttpClientRequest.setHeaders({ ...options.headers, ...headers }),
          HttpClientRequest.bearerToken(Redacted.value(token)),
          HttpClientRequest.bodyText(body, "application/json"),
        ),
      );
      return {
        status: response.status,
        headers: { ...response.headers } as Record<string, string>,
        body: Stream.mapError(response.stream, failed),
      };
    }, Effect.mapError(failed));
  });
