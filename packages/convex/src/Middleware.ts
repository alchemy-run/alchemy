import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import type { unhandled } from "effect/Types";
import type { Codec, FunctionKind } from "./Function.ts";

/** What a handler returns, as middleware sees it: passed on, never read. */
export interface Handled {
  readonly _: unique symbol;
}

/** The call a middleware wraps. */
export interface Call {
  readonly kind: FunctionKind;
  /** The function's path, such as `messages:list`. */
  readonly path: string;
  /** The decoded arguments. */
  readonly args: unknown;
}

/**
 * The function a middleware's Layer provides. It runs `next` (the handler and
 * the middleware after it) with the services this middleware provides, and
 * may fail with its declared error instead.
 */
export interface MiddlewareShape<Provides, E, Requires> {
  (
    next: Effect.Effect<Handled, unhandled, Provides>,
    call: Call,
  ): Effect.Effect<Handled, unhandled | E, Requires>;
}

/** What a middleware declares: its name and the error callers decode. */
export interface MiddlewareDeclaration<
  Provides = any,
  Error extends Codec | undefined = Codec | undefined,
  Requires = any,
> {
  readonly middleware: string;
  readonly error: Error;
  /** Type-level only: the services it provides to the handler. */
  readonly "~provides"?: Provides;
  /** Type-level only: the services it needs from the function it wraps. */
  readonly "~requires"?: Requires;
}

/** Any middleware class: its tag and what it declares. */
export type AnyMiddleware = MiddlewareDeclaration & Context.Key<any, any>;

// Each helper distributes over one middleware at a time, so an empty list
// gives `never` rather than `unknown`.
type ProvidesOne<M> = M extends MiddlewareDeclaration<infer P, any, any> ? P : never;
type ErrorOne<M> =
  M extends MiddlewareDeclaration<any, infer E, any>
    ? E extends Codec
      ? E["Type"]
      : never
    : never;
type RequiresOne<M> = M extends MiddlewareDeclaration<any, any, infer R> ? R : never;
type IdOne<M> = M extends Context.Key<infer Id, any> ? Id : never;

/** The services a list of middleware provides to a handler. */
export type ProvidesOf<M extends ReadonlyArray<AnyMiddleware>> = ProvidesOne<M[number]>;

/** The errors a list of middleware may fail a call with. */
export type MiddlewareErrorOf<M extends ReadonlyArray<AnyMiddleware>> = ErrorOne<M[number]>;

/** The services a list of middleware needs from the function it wraps. */
export type RequiresOf<M extends ReadonlyArray<AnyMiddleware>> = RequiresOne<M[number]>;

/** The tags of a list of middleware, which the serving Layer must provide. */
export type MiddlewareIds<M extends ReadonlyArray<AnyMiddleware>> = IdOne<M[number]>;

/**
 * Declare middleware: code that runs around every function that lists it,
 * after Convex decodes the arguments and before the handler. It can provide a
 * service to the handler, such as the signed-in user, and fail the call with
 * a typed error that every caller decodes.
 *
 * `provides` is the service it gives the handler, and `requires` the services
 * it reads from the function it wraps, such as `Convex.Auth` or
 * `Convex.Reader`. A function may only list middleware whose `requires` its
 * kind has: a mutation-only requirement on a query doesn't type-check.
 *
 * ### Requiring a Signed-In User
 * **Example:** Declare it
 * ```typescript
 * export class CurrentUser extends Context.Service<CurrentUser, { readonly id: string }>()(
 *   "app/CurrentUser",
 * ) {}
 * export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()("NotSignedIn", {}) {}
 *
 * export class RequireUser extends Convex.Middleware<
 *   RequireUser,
 *   { provides: CurrentUser; requires: Convex.Auth }
 * >()("RequireUser", { error: NotSignedIn }) {}
 * ```
 *
 * **Example:** Implement it with a Layer
 * ```typescript
 * export const RequireUserLive = Layer.succeed(RequireUser, (next) =>
 *   Effect.gen(function* () {
 *     const user = yield* Convex.identity;
 *     if (Option.isNone(user)) return yield* new NotSignedIn();
 *     return yield* next.pipe(Effect.provideService(CurrentUser, { id: user.value.subject }));
 *   }),
 * );
 * ```
 *
 * **Example:** List it on a function
 * ```typescript
 * export class AddMessage extends Convex.Mutation<AddMessage>()("messages:add", {
 *   args: Schema.Struct({ body: Schema.String }),
 *   middleware: [RequireUser],
 * }) {}
 * ```
 *
 * @primitive
 * @product Functions
 */
export const Middleware =
  <Self, Config extends { provides?: any; requires?: any } = {}>() =>
  <const Name extends string, Error extends Codec | undefined = undefined>(
    name: Name,
    options: { readonly error?: Error } = {},
  ) =>
    Object.assign(
      Context.Service<
        Self,
        MiddlewareShape<
          "provides" extends keyof Config ? Config["provides"] : never,
          Error extends Codec ? Error["Type"] : never,
          "requires" extends keyof Config ? Config["requires"] : never
        >
      >()(`Convex.Middleware/${name}`),
      { middleware: name, error: options.error as Error },
    ) as Context.ServiceClass<
      Self,
      `Convex.Middleware/${Name}`,
      MiddlewareShape<
        "provides" extends keyof Config ? Config["provides"] : never,
        Error extends Codec ? Error["Type"] : never,
        "requires" extends keyof Config ? Config["requires"] : never
      >
    > &
      MiddlewareDeclaration<
        "provides" extends keyof Config ? Config["provides"] : never,
        Error,
        "requires" extends keyof Config ? Config["requires"] : never
      >;
