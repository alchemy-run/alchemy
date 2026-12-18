/**
 * What the modules that `Convex.Server` generates call inside Convex. Each
 * one serves a declared function through the server's Layers.
 * @internal
 */
import { runtimeConfigProvider } from "alchemy/Runtime";
import { entrypointLayer, entrypointTag, stackFromEnv } from "alchemy/Runtime/Bootstrap";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { deploymentVariables } from "./internal/runtime.ts";
import { serve } from "./Serve.ts";
import { definitionOf, type ServerFunction } from "./ServerResource.ts";

const layers = new WeakMap<object, Layer.Layer<any, ConfigError>>();

/**
 * The handlers of a server's functions, built once per Convex isolate from
 * the default export of its file. The default runtime has no Node.js
 * Layers: their files are left out of its bundle. Their functions get a
 * handler that only fails, which nothing calls.
 */
const serverLayer = (server: object, functions: ReadonlyArray<ServerFunction>) => {
  const cached = layers.get(server);
  if (cached !== undefined) return cached;
  // Each declaration's key, as the handler `Convex.serve` looks it up by.
  const context = (handler: (fn: ServerFunction) => unknown, list = functions) =>
    Context.makeUnsafe<any>(new Map(list.map((fn) => [fn.key, handler(fn)])));
  const absent = Layer.succeedContext(
    context(
      (fn) => () => Effect.die(new Error(`"${fn.path}" runs in Convex's Node.js runtime.`)),
      functions.filter((fn) => fn.runtime === "node"),
    ),
  );
  const layer: Layer.Layer<any, ConfigError> = Layer.effectContext(
    Effect.gen(function* () {
      const built = yield* Layer.build(
        entrypointLayer(server).pipe(Layer.provide(absent), Layer.provideMerge(stackFromEnv)),
      );
      // What the server's runtime context kept when Platform served the shape.
      const exports: Effect.Effect<{ shape: Record<string, unknown> }> = Context.get(
        built,
        entrypointTag,
      ).RuntimeContext.exports;
      const { shape } = yield* exports;
      return context((fn) => shape[fn.path]);
    }).pipe(
      Effect.provideService(
        ConfigProvider.ConfigProvider,
        runtimeConfigProvider(deploymentVariables),
      ),
    ),
  );
  layers.set(server, layer);
  return layer;
};

/** Serve the function at `path` of `server`, the default export of the server's file. */
export const serverFunction = (server: object, path: string) => {
  const functions = definitionOf(server)?.functions ?? [];
  const fn = functions.find((candidate) => candidate.path === path);
  if (fn === undefined) throw new Error(`The Convex.Server lists no function "${path}".`);
  return serve(fn, serverLayer(server, functions));
};
