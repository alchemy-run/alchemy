import { NodeServices } from "@effect/platform-node";
import { serve } from "alchemy/Gateway/Serve";
import * as Effect from "effect/Effect";
// The Worker a `SandboxGateway` layer deploys. `virtual:alchemy-gateway-program`
// is the sandbox's own `main`: the gateway runs the same program's
// Construction to build its bindings, and never its handlers.
// @ts-expect-error resolved by the gateway's bundler plugin
import program from "virtual:alchemy-gateway-program";
import { Worker } from "./Worker.ts";
import { WorkerEnvironment } from "./WorkerRuntime.ts";

export default class SandboxGatewayWorker extends Worker<SandboxGatewayWorker>()(
  "SandboxGateway",
  { main: import.meta.url },
  Effect.gen(function* () {
    // A Worker's program reads its environment while it is constructed (a
    // Durable Object's harness, a native binding): here that is the
    // gateway's own, which also holds what the bindings bound at deploy.
    const env = yield* WorkerEnvironment;
    return { fetch: yield* serve(program, { env: env as Record<string, unknown> }) };
  }).pipe(
    // The program's Construction may use a Node host's services (the file
    // system, child processes); the Worker has them through `nodejs_compat`.
    Effect.provide(NodeServices.layer),
  ),
) {}
