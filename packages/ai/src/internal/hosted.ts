/**
 * A provider's own API as a cloud serves it: Effect AI writes the request and
 * reads the response, and the cloud's binding carries them.
 *
 * @internal
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

/** One request to a model: its JSON, and the headers that are the provider's own. */
export interface HostedRequest {
  readonly body: string;
  readonly headers: Readonly<Record<string, string>>;
}

/** Sends a request the way a cloud takes it, and gives its response whatever the status. */
export type SendRequest = (
  request: HostedRequest,
) => Effect.Effect<Response, { readonly message: string }>;

/** A cloud binding's answer, whose body is a `Stream`, as the web's `Response`. */
export const responseOf = <E>({
  status,
  headers,
  body,
}: {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Stream.Stream<Uint8Array, E>;
}): Effect.Effect<Response> =>
  Effect.map(
    Stream.toReadableStreamEffect(body),
    (stream) => new Response(stream, { status, headers }),
  );

/**
 * An HTTP client whose every request goes to the model, the only one Effect
 * AI's makes. The provider's own headers are those that start with `prefix`.
 */
export const hostedClient = (
  send: SendRequest,
  prefix: string,
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      send({
        body: request.body._tag === "Uint8Array" ? new TextDecoder().decode(request.body.body) : "",
        headers: Object.fromEntries(
          Object.entries(request.headers).filter(([name]) => name.startsWith(prefix)),
        ),
      }).pipe(
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
        Effect.mapError(
          (cause) =>
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({
                request,
                cause,
                description: cause.message,
              }),
            }),
        ),
      ),
    ),
  );
