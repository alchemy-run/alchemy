/**
 * `serve` is generic over every declaration, whose failure type is whatever
 * its error schema says: the error channels here are typed by `Handler`.
 * @effect-diagnostics anyUnknownInErrorContext:off
 */

import type { Stack } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import type { RegisteredAction, RegisteredMutation, RegisteredQuery } from "convex/server";
import {
  actionGeneric,
  internalActionGeneric,
  internalMutationGeneric,
  internalQueryGeneric,
  mutationGeneric,
  queryGeneric,
} from "convex/server";
import { ConvexError, type Value } from "convex/values";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as EffectScheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import {
  failureSchemas,
  type FunctionDeclaration,
  type FunctionKind,
  type Handler,
  type ServicesOf,
} from "./Function.ts";
import {
  type AnyCtx,
  convexLogger,
  type DeclarationServices,
  deploymentVariables,
  deterministic,
  isolateScope,
  memoMap,
  queryClock,
  runtimeServices,
  servicesOf,
} from "./internal/runtime.ts";
import type { Handled, MiddlewareIds, MiddlewareShape } from "./Middleware.ts";

export type { DeclarationServices } from "./internal/runtime.ts";
import { fields, validator } from "./Value.ts";

type Visibility<F extends FunctionDeclaration> = F["internal"] extends true ? "internal" : "public";
type Encoded<S> = S extends Schema.Top ? S["Encoded"] : null;

/** The Convex function `serve` registers for a declaration. */
export type Served<F extends FunctionDeclaration> = F["kind"] extends "query"
  ? RegisteredQuery<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>
  : F["kind"] extends "mutation"
    ? RegisteredMutation<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>
    : RegisteredAction<Visibility<F>, F["args"]["Encoded"], Promise<Encoded<F["returns"]>>>;

const register = (kind: FunctionDeclaration["kind"], internal: boolean) => {
  switch (kind) {
    case "query":
      return internal ? internalQueryGeneric : queryGeneric;
    case "mutation":
      return internal ? internalMutationGeneric : mutationGeneric;
    case "action":
      return internal ? internalActionGeneric : actionGeneric;
  }
};

/** Turn a failed run into what Convex reports: a typed failure as `ConvexError`, a defect as an `Error`. */
const toThrown = (fn: FunctionDeclaration, cause: Cause.Cause<unknown>) =>
  Effect.gen(function* () {
    const failure = Cause.findErrorOption(cause);
    if (Option.isSome(failure)) {
      // The function's own error, or one of its middleware's.
      for (const schema of failureSchemas(fn)) {
        const data = yield* Schema.encodeUnknownEffect(schema)(failure.value).pipe(Effect.option);
        if (Option.isSome(data)) return new ConvexError(data.value as Value);
      }
    }
    return new Error(Cause.pretty(cause));
  });

/**
 * Register a declared function with Convex, implemented by `layer`. Export
 * it from a file in `convex/` under the declaration's path: `messages:list`
 * is the `list` export of `convex/messages.ts`.
 *
 * Convex checks the arguments' encoded shape before the handler runs, and
 * the handler decodes them with the declaration's schema. A typed failure
 * reaches the caller as a `ConvexError` holding the encoded value, and rolls
 * a mutation back.
 *
 * The Layer is built once per Convex isolate, the first time any function
 * that uses it runs, and shared by every function it provides.
 *
 * ### Serving Functions
 * **Example:** `convex/messages.ts`
 * ```typescript
 * import { MessagesLive } from "../src/messages.live.ts";
 * import { AddMessage, ListMessages } from "../src/messages.ts";
 *
 * export const list = Convex.serve(ListMessages, MessagesLive);
 * export const add = Convex.serve(AddMessage, MessagesLive);
 * ```
 *
 * @primitive
 * @product Functions
 */
export const serve = <F extends FunctionDeclaration & Context.Key<any, any>>(
  fn: F,
  layer: Layer.Layer<
    F["Identifier"] | MiddlewareIds<F["middleware"]>,
    ConfigError,
    DeclarationServices
  >,
): Served<F> => {
  // Built once per isolate, on first use: it reads the deployment's variables.
  let provided: Layer.Layer<any, ConfigError, never> | undefined;
  const program = (ctx: AnyCtx, rawArgs: unknown) =>
    Effect.gen(function* () {
      // A binding's constructor reads what it bound at deploy from these.
      // Declaring a resource needs its provider only at deploy.
      provided ??= Layer.provide(
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- providers are type-only at runtime: a declaration never calls one
        layer as Layer.Layer<any, ConfigError, Stack | Stage>,
        runtimeServices(),
      );
      const context = yield* Layer.buildWithMemoMap(provided, memoMap, isolateScope);
      const handler = Context.get(context, fn) as Handler<any, any, any, any>;
      const args = yield* Schema.decodeUnknownEffect(fn.args)(rawArgs).pipe(Effect.orDie);
      // The first middleware listed runs outermost.
      const call = { kind: fn.kind, path: fn.path, args };
      const run = fn.middleware.reduceRight(
        (next, middleware) =>
          (Context.get(context, middleware) as MiddlewareShape<any, any, any>)(next, call),
        handler(args) as unknown as Effect.Effect<Handled, any, any>,
      );
      // The handler's type let it ask only for its kind's services and its
      // middleware's, which the middleware provided.
      const value = yield* (run as Effect.Effect<unknown, any, ServicesOf<FunctionKind>>).pipe(
        Effect.provideContext(servicesOf(fn.kind, ctx)),
      );
      return fn.returns === undefined
        ? null
        : yield* Schema.encodeEffect(fn.returns)(value).pipe(Effect.orDie);
    });

  const handler = async (ctx: AnyCtx, rawArgs: unknown) => {
    // Bindings check this to skip their deploy-time wiring. Set here, not at
    // import: the deploying program imports this module too.
    globalThis.__ALCHEMY_RUNTIME__ = true;
    const configured = program(ctx, rawArgs).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, deploymentVariables),
      Effect.provideService(Logger.CurrentLoggers, new Set([convexLogger])),
    );
    const exit = await Effect.runPromiseExit(
      fn.kind === "action"
        ? configured
        : fn.kind === "query"
          ? configured.pipe(
              Effect.provideService(EffectScheduler.Scheduler, deterministic),
              Effect.provideService(Clock.Clock, queryClock),
            )
          : configured.pipe(Effect.provideService(EffectScheduler.Scheduler, deterministic)),
    );
    if (Exit.isSuccess(exit)) return exit.value;
    // Convex learns of a failure only by a throw: this is the boundary.
    throw await Effect.runPromise(toThrown(fn, exit.cause));
  };

  return register(
    fn.kind,
    fn.internal,
  )({
    args: fields(fn.args),
    ...(fn.returns === undefined ? {} : { returns: validator(fn.returns) }),
    handler,
  } as never) as unknown as Served<F>;
};
