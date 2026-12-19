import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { BindingFailure } from "../Egress.ts";
import { httpsOnly, type Operations, routed, unsent } from "./endpoints.ts";

const refused = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: { type: "api_error", message } }, { status });

/**
 * The `fetch` of a private Worker a Nanocode Agent uses as its `service`
 * egress: each model request the runner sends goes to `client`, a provider
 * binding's client, which authorizes it with this Worker's identity. A
 * request the binding cannot send is answered with an error, never sent
 * another way.
 */
export const serveEgress = <B extends keyof Operations>(
  backend: B,
  client: (request: {
    readonly body: Uint8Array;
    readonly headers: Readonly<Record<string, string>>;
    readonly path: Operations[B];
  }) => Effect.Effect<HttpClientResponse, BindingFailure, RuntimeContext>,
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    if (request.headers.upgrade === "websocket") return HttpServerResponse.fromWeb(httpsOnly());
    if (request.method !== "POST") return refused(403, "Unexpected Nanocode destination");
    const url = URL.parse(request.originalUrl);
    const body = yield* Effect.option(request.arrayBuffer);
    const out =
      url && body._tag === "Some"
        ? yield* Effect.option(
            Effect.tryPromise(() =>
              routed(backend === "bedrock" ? "claude" : "codex", backend, {
                url,
                headers: new Headers(request.headers),
                body: body.value,
              }),
            ),
          )
        : undefined;
    if (out?._tag !== "Some") return refused(400, "Unreadable model request");
    if (!out.value) return refused(403, "Unexpected Nanocode destination");
    return yield* client(out.value).pipe(
      Effect.map((response) => {
        // The body was decoded on the way in: its encoded length no longer holds.
        const {
          "content-length": _length,
          "content-encoding": _encoding,
          ...headers
        } = response.headers;
        return HttpServerResponse.stream(response.stream, { status: response.status, headers });
      }),
      Effect.catch((error) => Effect.succeed(HttpServerResponse.fromWeb(unsent(error)))),
    );
  });
