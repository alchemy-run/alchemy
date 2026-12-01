import { serve } from "alchemy/Gateway/Serve";
import * as Effect from "effect/Effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
// The program of the Function an `InvokeSandboxGateway` layer deploys.
// `virtual:alchemy-gateway-program` is the sandbox's own `main`: the gateway
// runs the same program's Construction to build its bindings, and never its
// handlers.
// @ts-expect-error resolved by the gateway's bundler plugin
import program from "virtual:alchemy-gateway-program";

/** One gateway request, as the sandbox sends it in an `Invoke` payload. */
interface Invocation {
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  /** Base64. */
  readonly body?: string;
}

const ORIGIN = "https://gateway.invalid";

/**
 * The gateway in the shape the Function's bootstrap resolves: an instance
 * whose `RuntimeContext.exports.handler` answers one `Invoke`.
 */
export default Effect.succeed({
  RuntimeContext: {
    exports: Effect.succeed({
      handler: Effect.gen(function* () {
        const fetch = yield* serve(program, { url: () => ORIGIN });
        const answer = Effect.fnUntraced(function* (event: Invocation) {
          const response = HttpServerResponse.toWeb(
            yield* fetch.pipe(
              Effect.provideService(
                HttpServerRequest.HttpServerRequest,
                HttpServerRequest.fromWeb(
                  new Request(`${ORIGIN}${event.path}`, {
                    method: event.method,
                    headers: event.headers,
                    ...(event.body === undefined
                      ? {}
                      : { body: Buffer.from(event.body, "base64") }),
                  }),
                ),
              ),
            ),
          );
          const body = yield* Effect.promise(() => response.arrayBuffer());
          return {
            status: response.status,
            headers: Object.fromEntries(response.headers),
            body: Buffer.from(body).toString("base64"),
          };
        });
        // Lambda calls a function that returns a promise.
        const run = Effect.runPromiseWith(yield* Effect.context<never>());
        return (event: Invocation) => run(answer(event));
      }),
    }),
  },
});
