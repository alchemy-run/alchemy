import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import type { HttpClient } from "effect/http/HttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import type { HttpServer } from "../Http.ts";
import { RuntimeConfigProviderLive } from "../Runtime.ts";
import type { Terminals } from "../Terminal.ts";
import { entrypointLayer, resolveProgram, runProcess, stackFromEnv } from "./Bootstrap.ts";
import { ManagedHttpShutdown } from "./ManagedHttpShutdown.ts";
import type { ProcessServices as PlatformServices } from "./Process.ts";

type ProcessServices = PlatformServices | HttpClient | SecureRandom.SecureRandom;

export interface ContainerPlatformLayers<E = never> {
  /** The runtime's platform services, and the `Terminals` sandbox terminals open with. */
  readonly services: Layer.Layer<PlatformServices | Terminals, E>;
  readonly httpServer: Layer.Layer<HttpServer, E, ProcessServices>;
}

export type ContainerMode = "server" | "job";

export const bootstrap = <Identity, IdentityError, PlatformError>(
  entrypoint: unknown,
  platform: ContainerPlatformLayers<PlatformError>,
  mode: ContainerMode,
  identity?: Layer.Layer<Identity, IdentityError, ProcessServices>,
  label = mode === "server" ? "Container server" : "Container job",
  options?: {
    /**
     * The platform's grace period between `SIGTERM` and `SIGKILL`. When set,
     * a server closes its program and instance scopes on `SIGTERM`, within
     * this budget; see `withManagedHttpShutdown`.
     */
    readonly shutdownTimeoutMs?: number;
  },
): Promise<void> => {
  const services = Layer.mergeAll(
    platform.services,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    Logger.layer([Logger.consolePretty()]),
  );
  const entry = entrypointLayer(entrypoint).pipe(Layer.provideMerge(stackFromEnv));
  const workload = identity === undefined ? entry : entry.pipe(Layer.provideMerge(identity));
  const host =
    mode === "server" ? workload.pipe(Layer.provideMerge(platform.httpServer)) : workload;
  const layers = host.pipe(
    Layer.provideMerge(services),
    Layer.provideMerge(RuntimeConfigProviderLive),
  );
  const managedShutdown = mode === "server" ? options?.shutdownTimeoutMs : undefined;
  const program = Effect.gen(function* () {
    const managed = yield* Effect.serviceOption(ManagedHttpShutdown);
    if (Option.isNone(managed)) {
      // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the dynamically bundled entrypoint owns its Effect requirements and errors
      return yield* resolveProgram("program").pipe(Effect.provide(layers), Effect.scoped);
    }
    // Instance services outlive HTTP responses and the program's own
    // finalizers; they close last, inside the shutdown budget.
    const context = yield* Layer.buildWithScope(layers, managed.value.dependencies);
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- the dynamically bundled entrypoint owns its Effect requirements and errors
    return yield* resolveProgram("program").pipe(
      Effect.provideContext(context),
      Scope.provide(managed.value.dependencies),
    );
  });
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- runProcess reports errors from the dynamically loaded entrypoint
  return runProcess(label, program, {
    exitOnComplete: mode === "job",
    managedHttpShutdownTimeoutMs: managedShutdown,
  });
};
