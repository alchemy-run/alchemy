import { safeHttpEffect } from "alchemy/HttpEffect";
import {
  type HttpRouter as ConvexHttpRouter,
  httpActionGeneric,
  httpRouter,
  ROUTABLE_HTTP_METHODS,
  type RoutableMethod,
} from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import { flow } from "effect/Function";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import type { ServicesOf } from "./Function.ts";
import { actionServices, deploymentVariables } from "./internal/runtime.ts";
import type { Registration } from "./internal/server/definition.ts";

/** Inspectable Effect routes. Convex reads these before it can run any Layer. */
export type HttpRoutes = readonly HttpRouter.Route<unknown, ServicesOf<"action">>[];

type RouteLayer = Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | Etag.Generator
  | FileSystem.FileSystem
  | HttpPlatform.HttpPlatform
  | Path.Path
  | HttpRouter.Request<"Requires", ServicesOf<"action">>
  | HttpRouter.Request<"GlobalRequires", ServicesOf<"action">>
  | HttpRouter.Request<"Error", any>
  | HttpRouter.Request<"GlobalError", any>
>;

/** The path Convex routes by. In a component it has no `httpPrefix`, and the URL of the request does. */
const RoutedPath = Context.Reference<string | undefined>("Convex.RoutedPath", {
  defaultValue: () => undefined,
});

/** Match routes on {@link RoutedPath}. `originalUrl` of the request keeps the whole URL. */
const atRoutedPath = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest;
    const path = yield* RoutedPath;
    const query = request.url.indexOf("?");
    const url =
      (path ?? request.url) + (path === undefined || query === -1 ? "" : request.url.slice(query));
    return yield* Effect.provideService(effect, HttpServerRequest, request.modify({ url }));
  });

/** A Convex router exported from a source file for a direct push. */
export type ServedHttp = ConvexHttpRouter & { readonly main: string };

/** The bundler knows the export name of generated HTTP routers. @internal */
export type HttpSource =
  | ServedHttp
  | {
      readonly main: string;
      readonly exportName: "http";
      readonly layer: Registration["handlers"];
    };

/**
 * For typed routes, list HttpAction declarations on Server or Component and pass their Layers to make().
 * Use this adapter for an existing router or a conventional project folder.
 * Literal paths register directly. Effect matches parameters within a Convex prefix.
 * In a conventional `convex/http.ts`, export
 * `http(routes)` as the default. For a direct push, name the source file.
 *
 * ```typescript
 * const routes = [HttpRouter.route("GET", "/health", HttpServerResponse.text("ok"))];
 * export const appHttp = Convex.http({ main: import.meta.url }, routes);
 * ```
 *
 * It also takes a router made with Convex's own `httpRouter`, such as one
 * that a library adds its routes to.
 *
 * ```typescript
 * const router = httpRouter();
 * addLibraryRoutes(router);
 * export const appHttp = Convex.http({ main: import.meta.url }, router);
 * ```
 */
export function http(routes: HttpRoutes): ConvexHttpRouter;
export function http(options: { main: string }, routes: HttpRoutes | ConvexHttpRouter): ServedHttp;
export function http(
  first: HttpRoutes | { main: string },
  second?: HttpRoutes | ConvexHttpRouter,
): ConvexHttpRouter {
  const options = "main" in first ? first : undefined;
  const routes = "main" in first ? second : first;
  if (routes === undefined) {
    throw new Error("Pass `Convex.http` routes, or `{ main }` and then routes or a Convex router.");
  }
  if ("isRouter" in routes) return Object.assign(routes, options);
  const router = effectHttp(routes, HttpRouter.addAll(routes));
  return options ? Object.assign(router, { main: options.main }) : router;
}

type RouteSpec = { readonly method: string; readonly path: string };

function routable(method: string): readonly RoutableMethod[] {
  if (method === "*") return ROUTABLE_HTTP_METHODS;
  const supported = ROUTABLE_HTTP_METHODS.find((m) => m === method);
  if (!supported)
    throw new Error(`Convex cannot register HTTP method ${method}. HEAD is served by GET.`);
  return [supported];
}

/** Register the static part of each route without constructing any handler Layers. @internal */
export function effectHttp(specs: readonly RouteSpec[], routes: RouteLayer): ConvexHttpRouter {
  const app = routes.pipe(
    Layer.provideMerge(Layer.succeed(ConfigProvider.ConfigProvider, deploymentVariables)),
    Layer.provide(HttpServer.layerServices),
  );
  // Made at the first request: Convex evaluates the module to list its routes.
  const makeHandler = () =>
    HttpRouter.toWebHandler(app, {
      disableLogger: true,
      middleware: flow(atRoutedPath, safeHttpEffect),
    }).handler;
  let handler: ReturnType<typeof makeHandler> | undefined;
  const actionAt = (path?: string) =>
    httpActionGeneric((ctx, request) => {
      // Bindings check this to skip their deploy-time wiring.
      globalThis.__ALCHEMY_RUNTIME__ = true;
      handler ??= makeHandler();
      return handler(request, Context.add(actionServices(ctx), RoutedPath, path));
    });
  const action = actionAt();
  const router = httpRouter();
  const { lookup } = router;
  router.lookup = (path, method) => {
    const match = lookup(path, method);
    // A route that a library added to this router keeps its own handler.
    return match && match[0] === action ? [actionAt(path), match[1], match[2]] : match;
  };
  const prefixes = new Set<string>();
  const declared = new Set<string>();
  for (const { method: verb, path } of specs) {
    for (const method of routable(verb)) {
      const route = method + " " + path;
      if (declared.has(route)) throw new Error(`Duplicate HTTP action: ${route}`);
      declared.add(route);
      const dynamic = path.search(/[:*]/);
      if (dynamic === -1) {
        router.route({ path, method, handler: actionAt(path) });
        continue;
      }
      // Convex only accepts slash-terminated prefixes. Several Effect routes
      // can share one prefix, and lookup supplies the component-relative path.
      const pathPrefix = path.slice(0, path.lastIndexOf("/", dynamic) + 1) || "/";
      // A trailing optional segment also matches the path without its slash.
      if (path.endsWith("?") && path.indexOf("/", dynamic) === -1 && pathPrefix !== "/") {
        const base = pathPrefix.slice(0, -1);
        router.route({ path: base, method, handler: actionAt(base) });
      }
      const key = method + " " + pathPrefix;
      if (!prefixes.has(key)) {
        prefixes.add(key);
        router.route({ pathPrefix, method, handler: action });
      }
    }
  }
  return router;
}
