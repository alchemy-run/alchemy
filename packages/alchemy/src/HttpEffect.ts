/**
 * The HTTP handler shape and its failure boundary, shared by every runtime
 * bridge. Kept apart from `Http.ts`, whose Bun and Node servers a Worker
 * bundle must not carry.
 */
import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as ErrorReporter from "effect/ErrorReporter";
import * as Exit from "effect/Exit";
import type { HttpBodyError } from "effect/http/HttpBody";
import * as EffectHttp from "effect/http/HttpEffect";
import { causeResponse, type HttpServerError } from "effect/http/HttpServerError";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";

export type HttpEffect<Req = never> = Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  HttpServerError | HttpBodyError,
  HttpServerRequest | Scope.Scope | Req
>;

/**
 * `effect`'s HttpEffect brands a request scope as "ejected" when ownership
 * is transferred to a consumer that outlives the handler's return — a
 * streaming response body, a WebSocket upgrade, an RPC stream. Bridges check
 * this before their close-on-return path: an ejected scope is closed by its
 * new owner when it finishes, not by the bridge.
 */
const scopeEjected = Symbol.for("effect/http/HttpEffect/scopeEjected");

export const isScopeEjected = (scope: Scope.Scope) => scopeEjected in scope;

export const safeHttpEffect = <Req = never>(
  handler: HttpEffect<Req> | Effect.Effect<HttpEffect<Req>>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  never,
  Req | HttpServerRequest | Scope.Scope
> =>
  Effect.catchCause(
    handler.pipe(
      // @ts-expect-error
      Effect.flatMap((response) =>
        HttpServerResponse.isHttpServerResponse(response) ? Effect.succeed(response) : response,
      ),
    ) as any as HttpEffect<Req>,
    (cause) =>
      // `causeResponse` is effect's native failure boundary: Respondable
      // failures keep their intended response (e.g. RouteNotFound -> 404),
      // client aborts map to 499, and everything else becomes an empty 500 —
      // the cause is never echoed to the network, as it can contain sensitive
      // data (prompt contents, API keys baked into error messages, internal
      // file paths).
      causeResponse(cause).pipe(
        Effect.flatMap(([response, reportableCause]) =>
          reportCause(reportableCause, "HTTP handler failed").pipe(Effect.as(response)),
        ),
      ),
  );

/**
 * Report a cause the network is not told about: to the registered
 * `ErrorReporter`s, or, with none, to the log under `message`.
 */
export const reportCause = (cause: Cause.Cause<unknown>, message: string): Effect.Effect<void> =>
  Effect.withFiber((fiber) =>
    fiber.getRef(ErrorReporter.CurrentErrorReporters).size > 0
      ? ErrorReporter.report(cause)
      : logUnreportedCause(cause, message),
  );

/**
 * No `ErrorReporter` is registered by default, so without a fallback a defect
 * in a deployed Function/Worker would produce a bare 500 and vanish without a
 * trace. Log the cause server-side so operators can debug, applying the same
 * filtering `ErrorReporter.make` reporters do: interrupts (client aborts) and
 * `ErrorReporter.ignore`-annotated values (Respondable errors like
 * RouteNotFound, and the response `causeResponse` appends) are not failures
 * and are skipped.
 */
const logUnreportedCause = (cause: Cause.Cause<unknown>, message: string) => {
  const failures = cause.reasons.filter(
    (reason) =>
      reason._tag !== "Interrupt" &&
      !ErrorReporter.isIgnored(reason._tag === "Fail" ? reason.error : reason.defect),
  );
  return failures.length === 0
    ? Effect.void
    : Effect.logError(message, Cause.fromReasons(failures));
};

/**
 * Serve `handler` as the root of a request, the way Effect's Node and Bun
 * servers do, and resolve the response to send.
 *
 * A request root is what runs the pre-response handlers middleware
 * registers (`HttpRouter.cors` adds its headers this way, to every response
 * but the preflight) and what opens the request's `http.server` span. A
 * bridge that converts a handler's response itself, rather than through an
 * Effect server, must serve it through this, or that middleware does
 * nothing.
 *
 * The handler runs interruptibly, so a deadline or a client abort reaches it.
 * It runs on the caller's `Scope` when there is one, so its resources live
 * until the caller closes that scope: a response body still streaming after
 * this returns can use them. Without one, the request's own scope closes once
 * the response is produced. When the handler fails, this fails with its cause; wrap the handler
 * in {@link safeHttpEffect} to answer every failure with a response instead.
 */
export const serveAsRequestRoot = <E, R>(
  handler: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
): Effect.Effect<
  HttpServerResponse.HttpServerResponse,
  E,
  Exclude<R, Scope.Scope> | HttpServerRequest
> =>
  Effect.gen(function* () {
    const scope = yield* Effect.serviceOption(Scope.Scope);
    const sent = yield* Deferred.make<HttpServerResponse.HttpServerResponse>();
    const failed = yield* Deferred.make<never, E>();
    // `toHandled` hands the final response, after the pre-response handlers,
    // to this callback rather than returning it. On a failure it answers
    // with the failure's response and fails with the cause plus that
    // response, so keep the handler's own cause to fail with.
    const exit = yield* EffectHttp.toHandled(
      Effect.interruptible(
        Option.isSome(scope) ? Effect.provideService(handler, Scope.Scope, scope.value) : handler,
      ).pipe(Effect.tapCause((cause) => Deferred.failCause(failed, cause))),
      (_, response) => Deferred.succeed(sent, response),
    ).pipe(Effect.exit);
    if (Exit.isFailure(exit)) {
      return yield* (yield* Deferred.isDone(failed))
        ? Deferred.await(failed)
        : Effect.failCause(exit.cause);
    }
    return yield* Deferred.await(sent);
  }) as Effect.Effect<
    HttpServerResponse.HttpServerResponse,
    E,
    Exclude<R, Scope.Scope> | HttpServerRequest
  >;
