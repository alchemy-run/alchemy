import * as Gateway from "alchemy/Gateway";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { packEnvValueKeepRedacted, RuntimeContext } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import { fromCloudflareFetcher, type Fetcher } from "../Fetcher.ts";
import { isWorker, Worker, WorkerEnvironment } from "./Worker.ts";

/** The service binding a Worker sandbox reaches its gateway through. */
const SERVICE = "ALCHEMY_GATEWAY";

/** An `HttpClient` over the sandbox Worker's service binding, when it has one. */
const serviceClient = Effect.gen(function* () {
  const env = yield* Effect.serviceOption(WorkerEnvironment);
  const service = Option.getOrUndefined(env)?.[SERVICE] as
    | { fetch: typeof globalThis.fetch }
    | undefined;
  if (service === undefined) return undefined;
  return yield* HttpClient.HttpClient.pipe(
    Effect.provide(
      FetchHttpClient.layer.pipe(
        Layer.provide(
          Layer.succeed(FetchHttpClient.Fetch, ((input, init) =>
            service.fetch(input, init)) as typeof globalThis.fetch),
        ),
      ),
    ),
  );
});

/**
 * The gateway of the Worker this runs in, as somewhere to route what leaves
 * a container it starts: the gateway's host, and the service binding that
 * reaches it. `undefined` in a Worker with no gateway.
 *
 * Pass both to the container's `interceptOutboundHttps`, and a container
 * with no internet reaches its gateway and nothing else.
 */
export const sandboxGatewayRoute: Effect.Effect<
  { readonly host: string; readonly fetcher: Fetcher } | undefined,
  never,
  RuntimeContext
> = Effect.gen(function* () {
  const env = yield* Effect.serviceOption(WorkerEnvironment);
  const service = Option.getOrUndefined(env)?.[SERVICE] as globalThis.Fetcher | undefined;
  const url = yield* (yield* RuntimeContext).get<string>(Gateway.SANDBOX_URL_KEY);
  if (service === undefined || url === undefined || !URL.canParse(url)) return undefined;
  return { host: new URL(url).host, fetcher: fromCloudflareFetcher(service) };
});

const entry = new URL(
  import.meta.url.endsWith(".ts") ? "./SandboxGatewayEntry.ts" : "./SandboxGatewayEntry.js",
  import.meta.url,
).pathname;

/**
 * Runs the sandbox's gateway as a Cloudflare Worker. Provide it to the
 * sandbox's binding Layers: it deploys one Worker for that sandbox, which
 * runs the same program's Construction to build the bindings, with their
 * credentials in its own environment. The sandbox gets the Worker's URL and
 * a token, and its bindings call the ones the Worker holds.
 *
 * A Worker caps a request body (100 MB on most plans) and has no CONNECT or
 * SOCKS, so it suits API calls and modest bodies. In our measurements it
 * forwarded a 16 MiB S3 object at 10–19 MiB/s both ways, and S3 bindings
 * ran at 12–26 MiB/s.
 *
 * @layer
 * @product Worker
 * @provides Alchemy.Gateway
 */
export const SandboxGateway = Layer.effect(
  Gateway.Gateway,
  // Yielding the resource class erases its `Providers` requirement; the
  // stack satisfies it at plan time.
  Effect.flatMap(Random, (makeRandom) =>
    Gateway.make(
      Effect.gen(function* () {
        const sandbox = yield* Self;
        const secret = yield* Namespace.push(sandbox.LogicalId, makeRandom("GatewayToken"));
        const worker = (yield* Namespace.push(
          sandbox.LogicalId,
          // The Worker's own program is the gateway's entry, so there is
          // nothing to construct here.
          Worker(
            Gateway.gatewayId(sandbox.LogicalId),
            {
              main: entry,
              env: { [Gateway.TOKEN_KEY]: secret.text },
              build: { input: { plugins: [Gateway.programPlugin(sandbox)] } },
            },
            Effect.succeed({}),
          ),
        )) as Worker;
        // A Worker cannot fetch a workers.dev url of its own account, so a
        // Worker sandbox calls its gateway through a service binding.
        if (isWorker(sandbox)) {
          yield* sandbox.bind("Gateway", {
            bindings: [{ type: "service", name: SERVICE, service: worker.workerName }],
          });
        }
        return {
          self: worker,
          url: worker.url as unknown as Output.Output<string, never>,
          token: secret.text as unknown as Output.Output<Redacted.Redacted<string>, never>,
          set: (key, output) =>
            worker.bind(`Gateway(${key})`, {
              env: { [key]: output.pipe(Output.map(packEnvValueKeepRedacted)) },
            }),
        } satisfies Gateway.Deployed;
      }),
      { type: Worker.Type, client: serviceClient },
    ),
  ),
);
