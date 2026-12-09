import type { ProviderCollectionLike } from "alchemy/Provider";
import type { HttpRouter as ConvexHttpRouter } from "convex/server";
import { httpActionGeneric, httpRouter, ROUTABLE_HTTP_METHODS } from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as Context from "effect/Context";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import type * as Path from "effect/Path";
import type { ServicesOf } from "./Function.ts";
import {
  type AnyCtx,
  convexLogger,
  type DeclarationServices,
  deploymentVariables,
  runtimeServices,
  servicesOf,
} from "./internal/runtime.ts";

/**
 * Routes for `convex/http.ts`: an `HttpApi`, plain routes and middleware,
 * as a Layer. A handler may use what an action may: run functions, schedule,
 * read files and call the clients of Alchemy bindings.
 */
export type HttpRoutes = Layer.Layer<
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
  | DeclarationServices
>;

/** Convex's runtime lacks a few web APIs Effect's router reads. */
const patchRuntime = () => {
  const urlCredentials = (() => {
    try {
      return new URL("https://convex.dev").username !== undefined;
    } catch {
      return false;
    }
  })();
  if (!urlCredentials) {
    globalThis.URL = class extends URL {
      override get username() {
        return "";
      }
      override get password() {
        return "";
      }
    };
  }
  const requestSignal = (() => {
    try {
      return new Request("https://convex.dev").signal !== undefined;
    } catch {
      return false;
    }
  })();
  if (!requestSignal) {
    Object.defineProperty(Request.prototype, "signal", {
      get: () => new AbortController().signal,
      configurable: true,
    });
  }
};

/**
 * Serve Effect HTTP routes from Convex, as `convex/http.ts`'s default export.
 * Every path and method goes to one HTTP action, and Effect's router picks
 * the route, so an `HttpApi` with its OpenAPI docs serves as it would
 * anywhere else. The routes Layer is built once per isolate.
 *
 * ### Serving an HttpApi
 * **Example:** `convex/http.ts`
 * ```typescript
 * import * as Convex from "@alchemy.run/convex/Server";
 * import { ApiLive } from "../src/api.live.ts";
 *
 * export default Convex.http(ApiLive);
 * ```
 *
 * **Example:** A handler runs a declared query
 * ```typescript
 * const NotesLive = HttpApiBuilder.group(Api, "notes", (handlers) =>
 *   handlers.handle("list", () => Convex.run(ListNotes, {}).pipe(Effect.orDie)),
 * );
 * export const ApiLive = HttpApiBuilder.layer(Api).pipe(Layer.provide(NotesLive));
 * ```
 *
 * @primitive
 * @product Functions
 */
export const http = (routes: HttpRoutes): ConvexHttpRouter => {
  patchRuntime();
  type Routes = Layer.Layer<
    never,
    never,
    Exclude<Layer.Services<HttpRoutes>, ProviderCollectionLike>
  >;
  // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- providers are type-only at runtime: a declaration never calls one
  const routesAtRuntime = routes as Routes;
  const app = routesAtRuntime.pipe(
    Layer.provideMerge(Layer.succeed(Logger.CurrentLoggers, new Set([convexLogger]))),
    Layer.provideMerge(Layer.succeed(ConfigProvider.ConfigProvider, deploymentVariables)),
    Layer.provide(runtimeServices()),
    Layer.provide(HttpServer.layerServices),
  );
  // Built on the first request, once per isolate: the routes' constructors
  // read the deployment's variables.
  const makeWeb = () => HttpRouter.toWebHandler(app, { disableLogger: true });
  let web: ReturnType<typeof makeWeb> | undefined;
  const action = httpActionGeneric((ctx, request) => {
    globalThis.__ALCHEMY_RUNTIME__ = true;
    web ??= makeWeb();
    // A handler gets what an action gets, from this request's ctx.
    const services = servicesOf("action", ctx as unknown as AnyCtx).pipe(
      Context.add(Console.Console, globalThis.console),
    );
    return web.handler(request, services);
  });
  const router = httpRouter();
  for (const method of ROUTABLE_HTTP_METHODS) {
    router.route({ pathPrefix: "/", method, handler: action });
  }
  return router;
};
