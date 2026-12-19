/**
 * Process bootstrap for the Effect form of `Bunny.Containers.Application` (a
 * Node process serving the bundled program in a Magic Containers container).
 * The generated entry imports this module and the user's `main`, nothing
 * else — see `alchemy/Runtime/Bootstrap` for why.
 */
import { NodeServices } from "@effect/platform-node";
import { NodeHttpServer } from "alchemy/Http";
import { RuntimeConfigProviderLive } from "alchemy/Runtime";
import {
  entrypointLayer,
  resolveProgram,
  runProcess,
  stackFromEnv,
} from "alchemy/Runtime/Bootstrap";
import { ManagedHttpShutdown } from "alchemy/Runtime/ManagedHttpShutdown";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

/**
 * Milliseconds a container gets, from SIGTERM, to drain requests and close
 * the program's scope before the process exits on its own.
 */
const SHUTDOWN_TIMEOUT_MS = 25_000;

/**
 * Resolve the bundled program (the runners registered via `host.run` /
 * serve) and run it with a Node HTTP server bound to `PORT`, so the returned
 * `{ fetch }` handler is served. On SIGTERM the server stops accepting,
 * in-flight requests finish, and the program's root scope closes.
 */
export const bootstrap = (entrypoint: unknown): Promise<void> => {
  const platform = Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    Logger.layer([Logger.consolePretty()]),
  );

  const services = entrypointLayer(entrypoint).pipe(
    Layer.provideMerge(stackFromEnv),
    Layer.provideMerge(NodeHttpServer({ hostname: "0.0.0.0" })),
    Layer.provideMerge(platform),
    Layer.provideMerge(RuntimeConfigProviderLive),
  );
  const program = Effect.gen(function* () {
    const managed = yield* Effect.serviceOption(ManagedHttpShutdown);
    if (Option.isNone(managed)) {
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the entrypoint is any platform program: `entrypointLayer` and `resolveProgram` are untyped in core
      return yield* resolveProgram("program").pipe(Effect.provide(services), Effect.scoped);
    }
    // Initializer dependencies outlive both run finalizers and HTTP responses.
    const context = yield* Layer.buildWithScope(services, managed.value.dependencies);
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the entrypoint is any platform program: `entrypointLayer` and `resolveProgram` are untyped in core
    return yield* resolveProgram("program").pipe(
      Effect.provideContext(context),
      Scope.provide(managed.value.dependencies),
    );
  });

  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the entrypoint is any platform program: `entrypointLayer` and `resolveProgram` are untyped in core
  return runProcess("Bunny container", program, {
    managedHttpShutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
  });
};
