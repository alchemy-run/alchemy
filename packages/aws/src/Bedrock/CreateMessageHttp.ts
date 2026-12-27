import { Credentials } from "@distilled.cloud/aws/Credentials";
import { Endpoint } from "@distilled.cloud/aws/Endpoint";
import { Region } from "@distilled.cloud/aws/Region";
import * as SigV4 from "@distilled.cloud/aws/SigV4";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import { dnsSuffixOf } from "../Partition.ts";
import { makeModelScopedHttpBinding } from "./BindingHttp.ts";
import {
  CreateMessage,
  CreateMessageError,
  type CreateMessageRequest,
  type CreateMessageResponse,
} from "./CreateMessage.ts";

/** Every failure that is not Anthropic's own answer, with what it said. */
const failed = (cause: unknown) =>
  new CreateMessageError({
    message: String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
  });

/** `POST /anthropic/v1/messages`, signed as the host in its region. */
const createMessage = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const region = yield* Region;
  const endpoint = yield* Effect.serviceOption(Endpoint);
  const http = yield* HttpClient.HttpClient;

  return Effect.fn("AWS.Bedrock.CreateMessage")(function* ({
    body,
    headers,
  }: CreateMessageRequest & { readonly modelId: string }) {
    // Read for each request: a role's session credentials rotate, and may
    // themselves be read over HTTP (a task role's are).
    const key = yield* Effect.provideService(credentials, HttpClient.HttpClient, http);
    const name = yield* region;
    const override = Option.isSome(endpoint) ? yield* endpoint.value : undefined;
    const origin = override ?? `https://bedrock-runtime.${name}.${dnsSuffixOf(name)}`;
    const signed = yield* SigV4.sign({
      method: "POST",
      url: `${origin.replace(/\/+$/, "")}/anthropic/v1/messages`,
      headers: {
        "anthropic-version": "2023-06-01",
        ...headers,
        "content-type": "application/json",
      },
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
    } satisfies CreateMessageResponse;
  }, Effect.mapError(failed));
});

/** HTTP implementation of {@link CreateMessage}, on the `bedrock-runtime` endpoint. */
export const CreateMessageHttp = Layer.effect(
  CreateMessage,
  makeModelScopedHttpBinding({
    tag: "AWS.Bedrock.CreateMessage",
    operation: createMessage,
    // Bedrock authorizes the call as InvokeModel, or as the second with `stream: true`.
    actions: ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
  }),
);
