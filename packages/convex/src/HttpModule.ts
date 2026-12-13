import { RuntimeContext } from "alchemy/RuntimeContext";
import {
  type GenericActionCtx,
  type HttpRouter as ConvexHttpRouter,
  httpActionGeneric,
  httpRouter,
  ROUTABLE_HTTP_METHODS,
} from "convex/server";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import type * as FileSystem from "effect/FileSystem";
import type * as Etag from "effect/http/Etag";
import type * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import type * as Path from "effect/Path";
import {
  ActionRunner,
  Auth,
  MutationRunner,
  QueryRunner,
  Runner,
  Scheduler,
  type ServicesOf,
} from "./Function.ts";
import { deploymentVariables, runtimeContext } from "./internal/runtime.ts";

/** What a route handler may use: the services of a Convex action. */
export type HttpServices = ServicesOf<"action">;

/**
 * The routes of {@link HttpModule}: a Layer that adds routes to Effect's
 * `HttpRouter`, such as `HttpRouter.add("GET", "/health", ...)` or the Layer
 * of an `HttpApi`. Merge several with `Layer.mergeAll`.
 */
export type HttpRoutes = Layer.Layer<
  never,
  never,
  | HttpRouter.HttpRouter
  | Etag.Generator
  | FileSystem.FileSystem
  | HttpPlatform.HttpPlatform
  | Path.Path
  | HttpRouter.Request<"Requires", HttpServices>
  | HttpRouter.Request<"GlobalRequires", HttpServices>
  | HttpRouter.Request<"Error", any>
  | HttpRouter.Request<"GlobalError", any>
>;

const servicesOf = (ctx: GenericActionCtx<any>): Context.Context<HttpServices> =>
  Context.make(Auth, ctx.auth).pipe(
    Context.add(Scheduler, ctx.scheduler),
    Context.add(Runner, {
      runQuery: (reference, args) => ctx.runQuery(reference, args),
      runMutation: (reference, args) => ctx.runMutation(reference, args),
      runAction: (reference, args) => ctx.runAction(reference, args),
    }),
    Context.add(RuntimeContext, runtimeContext),
    Context.add(QueryRunner, (reference, ...args) => ctx.runQuery(reference, ...args)),
    Context.add(MutationRunner, (reference, ...args) => ctx.runMutation(reference, ...args)),
    Context.add(ActionRunner, (reference, ...args) => ctx.runAction(reference, ...args)),
  );

/**
 * The router of Convex for `routes`: one HTTP action that takes every path
 * and method, and gives the request to Effect's router. A path that no
 * route has answers 404.
 */
const convexRouter = (routes: HttpRoutes): ConvexHttpRouter => {
  const app = routes.pipe(
    Layer.provideMerge(Layer.succeed(ConfigProvider.ConfigProvider, deploymentVariables)),
    Layer.provide(HttpServer.layerServices),
  );
  // Made at the first request: Convex evaluates the module to list its routes.
  const makeHandler = () => HttpRouter.toWebHandler(app, { disableLogger: true }).handler;
  let handler: ReturnType<typeof makeHandler> | undefined;
  const action = httpActionGeneric((ctx, request) => {
    // Bindings check this to skip their deploy-time wiring.
    globalThis.__ALCHEMY_RUNTIME__ = true;
    handler ??= makeHandler();
    return handler(request, servicesOf(ctx));
  });
  const router = httpRouter();
  for (const method of ROUTABLE_HTTP_METHODS) {
    router.route({ pathPrefix: "/", method, handler: action });
  }
  return router;
};

/** What {@link HttpModule} takes besides the routes. */
export interface HttpModuleProps {
  /** The file that exports the class: `import.meta.url`. */
  readonly main: string;
}

const HttpModuleTypeId = Symbol.for("@alchemy.run/convex/HttpModule");

/** @internal */
export const isHttpModule = (value: unknown): value is AnyHttpModule =>
  typeof value === "function" && HttpModuleTypeId in value;

/** What `Convex.Functions` reads from a class made with {@link HttpModule}. */
export interface AnyHttpModule {
  readonly [HttpModuleTypeId]: typeof HttpModuleTypeId;
  readonly main: string;
  readonly kind: "http";
  readonly routes: HttpRoutes;
  /** The default export of `http.ts`. */
  readonly serve: () => ConvexHttpRouter;
}

/** The class that {@link HttpModule} makes. */
export interface HttpModuleClass extends AnyHttpModule {
  new (_: never): {};
}

/**
 * `http.ts` of the functions folder as a class. Its routes are a Layer for
 * Effect's `HttpRouter`, as a Cloudflare Worker has. A handler runs as a
 * Convex HTTP action: it calls queries and mutations with `Convex.run`.
 * Convex serves the routes on the site address of the deployment.
 * `Convex.Functions` takes the class as `http`.
 *
 * **Example:** A route that reads through a query
 * ```typescript
 * const Routes = HttpRouter.add(
 *   "GET",
 *   "/messages",
 *   Effect.gen(function* () {
 *     const messages = yield* Convex.run(ListMessages, { channel: "general" });
 *     return yield* HttpServerResponse.json(messages);
 *   }),
 * );
 *
 * export class Http extends Convex.HttpModule<Http>()({ main: import.meta.url }, Routes) {}
 * ```
 */
export const HttpModule =
  <_Self>() =>
  (props: HttpModuleProps, routes: HttpRoutes): HttpModuleClass =>
    class {
      static readonly [HttpModuleTypeId]: typeof HttpModuleTypeId = HttpModuleTypeId;
      static readonly kind = "http";
      static readonly main = props.main;
      static readonly routes = routes;
      static readonly serve = () => convexRouter(routes);
    };
