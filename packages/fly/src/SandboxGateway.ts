import * as Gateway from "alchemy/Gateway";
import * as Namespace from "alchemy/Namespace";
import * as Output from "alchemy/Output";
import { Random } from "alchemy/Random";
import { packEnvValueKeepRedacted } from "alchemy/RuntimeContext";
import { Self } from "alchemy/Self";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Redacted from "effect/Redacted";
import { Service, type ServiceProps } from "./Service.ts";

const entry = new URL(
  import.meta.url.endsWith(".ts") ? "./SandboxGatewayEntry.ts" : "./SandboxGatewayEntry.js",
  import.meta.url,
).pathname;

/** Where the gateway's Machine runs, and its size. */
export type SandboxGatewayProps = Pick<ServiceProps, "region" | "guest">;

/**
 * Runs the sandbox's gateway as a Fly Service. Provide it to the sandbox's
 * binding Layers: it deploys one Service (and its App) for that sandbox,
 * which runs the same program's Construction to build the bindings, with
 * their credentials as App secrets. The sandbox gets the Service's URL and
 * a token, and its bindings call the ones the Service holds.
 *
 * A Fly Service is a process on a Machine: it streams requests and
 * responses of any size and keeps connections open, and it is billed while
 * it runs. Its default Machine (a shared CPU, 256 MB) is throttled once it
 * spends its CPU burst, and moved a 16 MiB S3 object at about 3 MiB/s. A
 * performance Machine with 1 CPU and 2 GB, in the Region nearest the
 * sandbox and the services it calls, forwarded it at 26–30 MiB/s, and S3
 * bindings ran at 8–38 MiB/s. Fly's proxy holds a request body past 10 MB
 * until the answer begins, or for 3 seconds: a binding call is answered at
 * once, but an upload through `Gateway.proxy` waits.
 *
 * ### Provide the layer
 * **Example:** The default Machine
 * ```typescript
 * Effect.provide(GitHub.CreateIssueHttp.pipe(Layer.provide(Fly.SandboxGateway())))
 * ```
 *
 * **Example:** A performance Machine near the sandbox
 * ```typescript
 * Fly.SandboxGateway({
 *   region: "sjc",
 *   guest: { cpuKind: "performance", cpus: 1, memoryMb: 2048 },
 * })
 * ```
 *
 * @layer
 * @product Service
 * @provides Alchemy.Gateway
 */
export const SandboxGateway = (props?: SandboxGatewayProps) =>
  Layer.effect(
    Gateway.Gateway,
    // Yielding the resource class erases its `Providers` requirement; the
    // stack satisfies it at plan time.
    Effect.flatMap(Random, (makeRandom) =>
      Gateway.make(
        Effect.gen(function* () {
          const sandbox = yield* Self;
          const secret = yield* Namespace.push(sandbox.LogicalId, makeRandom("GatewayToken"));
          const service = (yield* Namespace.push(
            sandbox.LogicalId,
            // The Service's own program is the gateway's entry, so there is
            // nothing to construct here.
            Service(
              Gateway.gatewayId(sandbox.LogicalId),
              {
                ...props,
                main: entry,
                env: { [Gateway.TOKEN_KEY]: secret.text },
                build: { input: { plugins: [Gateway.programPlugin(sandbox)] } },
              },
              Effect.succeed({}),
            ),
          )) as Service;
          return {
            self: service,
            url: service.url as unknown as Output.Output<string, never>,
            token: secret.text as unknown as Output.Output<Redacted.Redacted<string>, never>,
            set: (key, output) =>
              service.bind(`Gateway(${key})`, {
                env: { [key]: output.pipe(Output.map(packEnvValueKeepRedacted)) },
              }),
          } satisfies Gateway.Deployed;
        }),
        { type: Service.Type },
      ),
    ),
  );
