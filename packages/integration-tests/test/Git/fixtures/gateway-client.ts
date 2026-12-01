import * as AWS from "@alchemy.run/aws";
import * as Binding from "alchemy/Binding";
import * as Gateway from "alchemy/Gateway";
import * as Output from "alchemy/Output";
import { RuntimeContext } from "alchemy/RuntimeContext";
import * as Cause from "effect/Cause";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";

/** Where the git host's URL is bound for this program. */
const HOST_URL = "GIT_HOST_URL";

/**
 * The git host's URL. At deploy it is the host Worker's; a deployed bundle
 * reads what was bound then, so the Worker's own program (which a Lambda
 * cannot load) is never part of it.
 */
const hostUrl: Effect.Effect<Effect.Effect<string | undefined>> = globalThis.__ALCHEMY_RUNTIME__
  ? (Effect.map(Effect.service(RuntimeContext), (ctx) =>
      ctx.get<string>(HOST_URL),
    ) as Effect.Effect<Effect.Effect<string | undefined>>)
  : (Effect.promise(() => import("./stack.ts")).pipe(
      Effect.flatMap((stack) => stack.default),
      Effect.flatMap((host) =>
        Output.named(host.url as Output.Output<string | undefined, never>, HOST_URL).asEffect(),
      ),
    ) as Effect.Effect<Effect.Effect<string | undefined>>);

/**
 * The git host as an origin of a sandbox gateway: what a program in a
 * sandbox is handed to reach it. The gateway forwards every request as it
 * was sent, so the git suites' own credentials and failures cross it too.
 */
interface GitOrigin extends Binding.Service<
  GitOrigin,
  "Test.GitOrigin",
  () => Effect.Effect<{ readonly origin: Effect.Effect<Gateway.Origin> }>
> {}
const GitOrigin = Binding.Service<GitOrigin>("Test.GitOrigin");

const GitOriginLive = Layer.succeed(
  GitOrigin,
  Effect.fn(function* () {
    const url = yield* hostUrl;
    const origin = yield* Gateway.proxy(
      "Test.GitOrigin()",
      Effect.map(url, (url) => ({ url: String(url).replace(/\/+$/, ""), headers: {} })),
    );
    return { origin };
  }),
);

/**
 * A Lambda function whose gateway, a Lambda Web Function, forwards to the
 * git host. It answers with the origin a sandbox would be given: the
 * gateway's URL and a token for it.
 *
 * Both are on Lambda because the git host is a Worker: a Worker gateway
 * cannot fetch a workers.dev host of its own account (error 1042), and a
 * Lambda gateway builds its host's program, which a Worker's is not.
 */
export default class GitGatewayClient extends AWS.Lambda.Function<GitGatewayClient>()(
  "GitGatewayLambdaClient",
  { main: import.meta.filename, timeout: Duration.seconds(30), functionUrl: true },
  Effect.gen(function* () {
    const remote = yield* GitOrigin();
    return {
      fetch: Effect.gen(function* () {
        // A client the gateway holds is a stand-in: its members are read by yielding them.
        return yield* HttpServerResponse.json(yield* remote.origin);
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.succeed(HttpServerResponse.text(Cause.pretty(cause), { status: 500 })),
        ),
      ),
    };
  }).pipe(Effect.provide(GitOriginLive.pipe(Layer.provide(AWS.Lambda.SandboxGateway)))),
) {}
