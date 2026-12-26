/**
 * Process bootstrap for `GCP.Run.Service`. The generated entry imports
 * this module and the user's `main`, nothing else — see
 * `alchemy/Runtime/Bootstrap` for why.
 *
 * Runtime credentials come from the Cloud Run metadata server (the
 * service's runtime service account), so HTTP bindings call GCP with
 * exactly the IAM the deploy granted — never the deploy-time token.
 */
import { BunServices } from "@effect/platform-bun";
import { BunHttpServer } from "alchemy/Http";
import { RuntimeConfigProviderLive } from "alchemy/Runtime";
import {
  entrypointLayer,
  resolveProgram,
  runProcess,
  stackFromEnv,
} from "alchemy/Runtime/Bootstrap";
import { ManagedHttpShutdown } from "alchemy/Runtime/ManagedHttpShutdown";
import { TerminalsBun } from "alchemy/Runtime/TerminalBun";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import { fromMetadataServer } from "../MetadataCredentials.ts";

/**
 * Cloud Run sends `SIGTERM` when it stops an instance and `SIGKILL` 10
 * seconds later. Managed shutdown interrupts the program and closes the
 * instance scope inside that window, so finalizers run: telemetry exporters
 * flush their last batch, pools close.
 */
const SHUTDOWN_BUDGET_MS = 10_000;

/** Serve the bundled program with a Bun HTTP server on the injected `PORT`. */
export const bootstrap = (entrypoint: unknown): Promise<void> => {
  // Cloud Run sets `PORT` only on the ingress container; a sidecar
  // `GCP.Run.Container` gets its port from `ALCHEMY_HTTP_PORT`.
  // oxlint-disable-next-line node/no-process-env -- bootstrap: sets the port the program's ConfigProvider reads, before any Effect runs
  if (process.env.ALCHEMY_HTTP_PORT && !process.env.PORT) {
    // oxlint-disable-next-line node/no-process-env -- bootstrap: sets the port the program's ConfigProvider reads, before any Effect runs
    process.env.PORT = process.env.ALCHEMY_HTTP_PORT;
  }
  const platform = Layer.mergeAll(
    BunServices.layer,
    TerminalsBun,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    Logger.layer([Logger.consolePretty()]),
  );

  const services = entrypointLayer(entrypoint).pipe(
    Layer.provideMerge(stackFromEnv),
    Layer.provideMerge(fromMetadataServer()),
    Layer.provideMerge(BunHttpServer({ hostname: "0.0.0.0" })),
    Layer.provideMerge(platform),
    Layer.provideMerge(RuntimeConfigProviderLive),
  );

  const program = Effect.gen(function* () {
    const managed = yield* Effect.serviceOption(ManagedHttpShutdown);
    if (Option.isNone(managed)) {
      return yield* resolveProgram("program").pipe(Effect.provide(services), Effect.scoped);
    }
    // Instance services outlive the program's own finalizers; they close
    // last, inside the SIGTERM window.
    const context = yield* Layer.buildWithScope(services, managed.value.dependencies);
    return yield* resolveProgram("program").pipe(
      Effect.provideContext(context),
      Scope.provide(managed.value.dependencies),
    );
  });

  return runProcess("Cloud Run service", program, {
    managedHttpShutdownTimeoutMs: SHUTDOWN_BUDGET_MS,
  });
};
