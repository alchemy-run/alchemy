import { Credentials } from "@distilled.cloud/gcp/Credentials";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as GCPBindings from "../GCPBindings.ts";
import {
  CreateMessage,
  CreateMessageError,
  type AnthropicPublisherModel,
  type CreateMessageRequest,
  type CreateMessageResponse,
} from "./CreateMessage.ts";

const TAG = "GCP.AIPlatform.CreateMessage";

/** The version of Anthropic's API Vertex AI takes, in the body and not as a header. */
const VERSION = "vertex-2023-10-16";

/** Every failure that is not an HTTP answer, with what it said. */
const failed = (cause: unknown) =>
  new CreateMessageError({
    message: String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
  });

const hostOf = (location: string) =>
  location === "global"
    ? "aiplatform.googleapis.com"
    : location === "us" || location === "eu"
      ? `aiplatform.${location}.rep.googleapis.com`
      : `${location}-aiplatform.googleapis.com`;

/** `POST …/publishers/anthropic/models/{model}`, as the host's service account. */
const createMessage = Effect.gen(function* () {
  const credentials = yield* Credentials;
  const http = yield* HttpClient.HttpClient;

  return Effect.fn(TAG)(function* (
    { model, location = "global" }: AnthropicPublisherModel,
    { body, headers }: CreateMessageRequest,
  ) {
    const { model: _, ...message } = yield* Effect.try({
      try: () => JSON.parse(body) as Record<string, unknown>,
      catch: failed,
    });
    // Read for each request: an access token lives for an hour.
    const { accessToken, project, quotaProject } = yield* credentials;
    if (!project) return yield* failed("no GCP project id in the runtime credentials");
    const method = message.stream === true ? "streamRawPredict" : "rawPredict";
    const { "anthropic-version": __, ...rest } = headers ?? {};
    const response = yield* http.execute(
      HttpClientRequest.post(
        `https://${hostOf(location)}/v1/projects/${project}/locations/${location}/publishers/anthropic/models/${model}:${method}`,
      ).pipe(
        HttpClientRequest.setHeaders({
          ...rest,
          ...(quotaProject === undefined ? {} : { "x-goog-user-project": quotaProject }),
        }),
        HttpClientRequest.bearerToken(Redacted.value(accessToken)),
        HttpClientRequest.bodyText(
          JSON.stringify({ ...message, anthropic_version: VERSION }),
          "application/json",
        ),
      ),
    );
    return {
      status: response.status,
      headers: { ...response.headers } as Record<string, string>,
      body: Stream.mapError(response.stream, failed),
    } satisfies CreateMessageResponse;
  }, Effect.mapError(failed));
});

/**
 * HTTP implementation of {@link CreateMessage}.
 *
 * @layer
 * @provides GCP.AIPlatform.CreateMessage
 */
export const CreateMessageHttp = Layer.effect(
  CreateMessage,
  Effect.gen(function* () {
    const bind = yield* GCPBindings.Bind;
    const send = yield* GCPBindings.withCredentials(createMessage);

    return Effect.fn(function* (target: string | AnthropicPublisherModel) {
      const model = typeof target === "string" ? { model: target } : target;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const id = `anthropic/${model.model}@${model.location ?? "global"}`;
        yield* bind`${TAG}(${{ LogicalId: id }})`({
          // Publisher models have no resource IAM policy; aiplatform.user is
          // the narrowest predefined role carrying aiplatform.endpoints.predict.
          iam: [{ role: "roles/aiplatform.user" }],
        });
      }
      return (request: CreateMessageRequest) => send(model, request);
    });
  }),
);
