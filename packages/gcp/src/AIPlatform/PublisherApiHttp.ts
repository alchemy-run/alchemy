import { Credentials } from "@distilled.cloud/gcp/Credentials";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Redacted from "effect/Redacted";
import * as Stream from "effect/Stream";
import * as GCPBindings from "../GCPBindings.ts";

/**
 * Shared scaffolding for the APIs of model providers that Vertex AI answers
 * beside its own: Anthropic's Messages and OpenAI's Responses.
 *
 * NOT exported from `index.ts`.
 */

/** A provider's model, addressed by its id under a location. */
interface PublisherModel {
  readonly model: string;
  readonly location?: string;
}

/** A request's JSON as the provider's client writes it, and the provider's own headers. */
interface PublisherRequest {
  readonly body: string;
  readonly headers?: Readonly<Record<string, string>>;
}

const hostOf = (location: string) =>
  location === "global"
    ? "aiplatform.googleapis.com"
    : location === "us" || location === "eu"
      ? `aiplatform.${location}.rep.googleapis.com`
      : `${location}-aiplatform.googleapis.com`;

/**
 * Build the impl Effect for a binding to one publisher's API: the runtime
 * callable posts what `write` makes of a request as the host's service
 * account, and gives the response whatever its status. The deploy-time half
 * grants that account `roles/aiplatform.user`.
 */
export const makePublisherHttpBinding = <Model extends PublisherModel, E>(options: {
  /** Fully-qualified binding tag, e.g. `GCP.AIPlatform.CreateMessage`. */
  readonly tag: string;
  readonly publisher: "anthropic" | "openai";
  /** The path under the publisher, and the JSON to send there. */
  readonly write: (
    model: string,
    request: Record<string, unknown>,
  ) => { readonly path: string; readonly body: Record<string, unknown> };
  /** A header of the provider's that Vertex AI does not take. */
  readonly omit?: string;
  /** Every failure that is not an HTTP answer, with what it said. */
  readonly failed: (message: string) => E;
}) =>
  Effect.gen(function* () {
    const failed = (cause: unknown) =>
      options.failed(
        String((cause as { readonly message?: unknown } | undefined)?.message ?? cause),
      );
    const bind = yield* GCPBindings.Bind;
    const send = yield* GCPBindings.withCredentials(
      Effect.gen(function* () {
        const credentials = yield* Credentials;
        const http = yield* HttpClient.HttpClient;

        return Effect.fn(options.tag)(function* (
          { model, location = "global" }: PublisherModel,
          request: PublisherRequest,
        ) {
          const { path, body } = yield* Effect.try({
            try: () => options.write(model, JSON.parse(request.body)),
            catch: failed,
          });
          // Read for each request: an access token lives for an hour.
          const { accessToken, project, quotaProject } = yield* credentials;
          if (!project) {
            return yield* Effect.fail(failed("no GCP project id in the runtime credentials"));
          }
          const headers = Object.entries(request.headers ?? {}).filter(
            ([name]) => name !== options.omit,
          );
          const response = yield* http.execute(
            HttpClientRequest.post(
              `https://${hostOf(location)}/v1/projects/${project}/locations/${location}/publishers/${options.publisher}/${path}`,
            ).pipe(
              HttpClientRequest.setHeaders({
                ...Object.fromEntries(headers),
                ...(quotaProject === undefined ? {} : { "x-goog-user-project": quotaProject }),
              }),
              HttpClientRequest.bearerToken(Redacted.value(accessToken)),
              HttpClientRequest.bodyText(JSON.stringify(body), "application/json"),
            ),
          );
          return {
            status: response.status,
            headers: { ...response.headers } as Record<string, string>,
            body: Stream.mapError(response.stream, failed),
          };
        }, Effect.mapError(failed));
      }),
    );

    return Effect.fn(function* (target: string | Model) {
      const model: PublisherModel = typeof target === "string" ? { model: target } : target;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const id = `${options.publisher}/${model.model}@${model.location ?? "global"}`;
        yield* bind`${options.tag}(${{ LogicalId: id }})`({
          // Publisher models have no resource IAM policy; aiplatform.user is
          // the narrowest predefined role carrying aiplatform.endpoints.predict.
          iam: [{ role: "roles/aiplatform.user" }],
        });
      }
      return (request: PublisherRequest) => send(model, request);
    });
  });
