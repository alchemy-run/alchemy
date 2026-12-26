import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import type { HttpClientResponse } from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import type { BindingFailure } from "../Egress.ts";
import { httpsOnly, type Operations, routed, unsent } from "./endpoints.ts";

const refused = (status: number, message: string) =>
  HttpServerResponse.jsonUnsafe({ error: { type: "api_error", message } }, { status });

type Client<B extends keyof Operations> = (request: {
  readonly body: Uint8Array;
  readonly headers: Readonly<Record<string, string>>;
  readonly path: Operations[B];
}) => Effect.Effect<HttpClientResponse, BindingFailure, RuntimeContext>;

/** Answers one provider request with `client`, or with an error when it may not leave. */
export const answerModel = Effect.fnUntraced(function* <B extends keyof Operations>(
  backend: B,
  client: Client<B>,
  request: Request,
) {
  if (request.headers.get("upgrade") === "websocket")
    return HttpServerResponse.fromWeb(httpsOnly());
  const out = yield* Effect.option(
    Effect.tryPromise(async () =>
      routed(backend === "bedrock" ? "claude" : "codex", backend, {
        url: new URL(request.url),
        headers: request.headers,
        body: await request.arrayBuffer(),
      }),
    ),
  );
  if (out._tag === "None") return refused(400, "Unreadable model request");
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

/**
 * The `fetch` of a private Worker a Nanocode Agent uses as its `service`
 * egress. The SDK's `Forward` reads the runner's envelope; each model request
 * in it goes to `client`, a provider binding's client, which authorizes it
 * with this Worker's identity. A request the binding cannot send is answered
 * with an error, never sent another way.
 */
export const serveEgress = <B extends keyof Operations>(backend: B, client: Client<B>) =>
  Effect.gen(function* () {
    const request = yield* Effect.option(
      HttpServerRequest.toWeb(yield* HttpServerRequest.HttpServerRequest),
    );
    if (request._tag === "None") return refused(400, "Unreadable model request");
    const context = yield* Effect.context<RuntimeContext>();
    // Resolves only in workerd; deploys and other hosts load this module too.
    const { Forward } = yield* Effect.promise(() => import("nanocode-ts/cloudflare"));
    const forward = Forward.create({
      fetch: (request) =>
        answerModel(backend, client, request).pipe(
          Effect.map((response) => HttpServerResponse.toWeb(response, { context })),
          (answer) => Effect.runPromiseWith(context)(answer, { signal: request.signal }),
        ),
    });
    return HttpServerResponse.fromWeb(yield* Effect.promise(() => forward.fetch(request.value)));
  });
