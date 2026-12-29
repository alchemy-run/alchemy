import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as Tracer from "effect/Tracer";

/**
 * The services in context where a host registers a listener or background
 * loop, to provide to it when it runs.
 *
 * Construction only registers the work: the host runs it later, outside
 * whatever the program provided around the registration. Every host's `listen`
 * and `run` captures with this, so they agree on what carries over.
 *
 * Left out is what belongs to the running program: its scope and Layer cache,
 * its config, and its logging and tracing, since hosts install telemetry
 * around the program after registration. `hostSupplied` adds services this
 * host supplies itself each time the work runs.
 */
export const captureServices = (
  ...hostSupplied: ReadonlyArray<Context.Key<any, any>>
): Effect.Effect<Context.Context<never>> =>
  Effect.map(
    Effect.context<never>(),
    Context.omit(
      ConfigProvider.ConfigProvider,
      Layer.CurrentMemoMap,
      Logger.CurrentLoggers,
      Scope.Scope,
      Tracer.ParentSpan,
      Tracer.Tracer,
      ...hostSupplied,
    ),
  );
