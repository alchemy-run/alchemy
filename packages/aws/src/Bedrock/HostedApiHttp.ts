import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Endpoint } from "@distilled.cloud/aws/Endpoint";
import { Region } from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { dnsSuffixOf } from "../Partition.ts";

/**
 * Shared scaffolding for the APIs of model providers that `bedrock-runtime`
 * answers beside its own: Anthropic's Messages and OpenAI's Responses.
 *
 * NOT exported from `index.ts`.
 */

/** A request's JSON as the provider's client writes it, and the provider's own headers. */
interface HostedApiRequest {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

/**
 * `POST {path}` on `bedrock-runtime`, signed as the host in its region. The
 * response comes back whatever its status, and `failed` is every failure that
 * is not one, with what it said.
 */
export const postHostedApi = <E>(options: {
  /** Fully-qualified binding tag, e.g. `AWS.Bedrock.CreateMessage`. */
  readonly tag: string;
  readonly path: string;
  /** Headers of every request, which its own win over. */
  readonly headers?: Readonly<Record<string, string>>;
  readonly failed: (message: string) => E;
}) =>
  Effect.gen(function* () {
    const credentials = yield* Credentials;
    const region = yield* Region;
    const endpoint = yield* Effect.serviceOption(Endpoint);
    const http = yield* HttpClient.HttpClient;
    const failed = (cause: unknown) =>
      options.failed(
        String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
      );

    return Effect.fn(options.tag)(function* ({
      body,
      headers,
    }: HostedApiRequest & { readonly modelId: string }) {
      // Read for each request: a role's session credentials rotate, and may
      // themselves be read over HTTP (a task role's are).
      const key = yield* Effect.provideService(credentials, HttpClient.HttpClient, http);
      const name = yield* region;
      const override = Option.isSome(endpoint) ? yield* endpoint.value : undefined;
      const origin = override ?? `https://bedrock-runtime.${name}.${dnsSuffixOf(name)}`;
      const signed = yield* SigV4.sign({
        method: "POST",
        url: `${origin.replace(/\/+$/, "")}${options.path}`,
        headers: { ...options.headers, ...headers, "content-type": "application/json" },
        body,
        accessKeyId: Redacted.value(key.accessKeyId),
        secretAccessKey: key.secretAccessKey,
        sessionToken: key.sessionToken,
        service: "bedrock",
        region: name,
      });
      const response = yield* http.execute(
        HttpClientRequest.post(signed.url).pipe(
          HttpClientRequest.setHeaders(signed.headers),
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
