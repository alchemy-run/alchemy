import type * as cf from "@cloudflare/workers-types";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Tracer from "effect/Tracer";
import type { HttpEffect } from "../../Http.ts";
import * as Output from "../../Output.ts";
import type { FunctionContext, FunctionListener } from "../../Runtime/Function.ts";
import { packEnvValueKeepRedacted, RuntimeContext, unpackEnvValue } from "../../RuntimeContext.ts";
import { EventLifetime } from "../EventLifetime.ts";
import { WorkerEnvironment } from "../WorkerEnvironment.ts";
import { makeRequestEffect } from "./HttpServer.ts";
import { fromInboundSocket, type InboundSocket } from "./Socket.ts";
import {
  EventHandlerMethods,
  ExportedHandlerMethods,
  isExportedHandlerMethod,
  isWorkerEvent,
  type WorkerEvent,
} from "./WorkerEvent.ts";

/** Something a hosted class or capture exports onto its Worker's bundle. */
export interface WorkerExportLike {
  readonly kind: string;
}

/** The engine-specific half of a Worker runtime context. */
export interface WorkerRuntimeContextOptions {
  /** The Worker resource type (e.g. `Cloudflare.Worker`). */
  readonly type: string;
  /** Services the host provides its init in every phase. */
  readonly hostServices?: Layer.Layer<any, never, any> | undefined;
  /**
   * The engine's own per-event services (its execution context): the bridge
   * provides them to each event, so a listener never keeps init's copy.
   */
  readonly eventServices?: ReadonlyArray<Context.Key<any, any>> | undefined;
}

const makeRequestHandler =
  <Req = never>(handler: HttpEffect<Req> | Effect.Effect<HttpEffect<Req>>) =>
  (event: any) =>
    isWorkerEvent(event) && event.type === "fetch"
      ? makeRequestEffect(event.input, handler, event.context)
      : undefined;

/**
 * The shape's `connect` handler, run for each inbound TCP connection or
 * UDP flow (forwarded by Spectrum or by another Worker's `connect()`). The
 * handler's Effect lives as long as the connection: workerd keeps the socket
 * open until it settles.
 */
const makeConnectHandler =
  (handler: (socket: InboundSocket) => Effect.Effect<void>): FunctionListener<void> =>
  (event) =>
    isWorkerEvent(event) && event.type === "connect"
      ? handler(fromInboundSocket(event.input as cf.Socket))
      : undefined;

/**
 * A shape's event handler (`scheduled`, `email`, `queue`, …), run for each
 * event of its type with the event's input (a `ScheduledController`, a
 * `ForwardableEmailMessage`, a `MessageBatch`, …). A bare Effect runs as is.
 * A failure fails the event.
 */
const makeShapeEventHandler =
  (type: WorkerEvent["type"], handler: unknown): FunctionListener =>
  (event) => {
    if (!isWorkerEvent(event) || event.type !== type) return undefined;
    const eff: unknown = typeof handler === "function" ? handler(event.input) : handler;
    // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- the shape is untyped; `listen` provides its requirements
    return Effect.isEffect(eff) ? Effect.orDie(eff as Effect.Effect<unknown, unknown>) : undefined;
  };

export interface WorkerRuntimeContext extends FunctionContext {
  export(name: string, value: any): Effect.Effect<void>;
  /** Whether Construction has exported `name` so far. */
  exported(name: string): boolean;
  shape: () => Record<string, any>;
}

export const makeWorkerRuntimeContext = (
  id: string,
  options: WorkerRuntimeContextOptions,
): WorkerRuntimeContext => {
  const listeners: Effect.Effect<FunctionListener>[] = [];
  const exports: Record<string, WorkerExportLike> = {};
  const env: Record<string, any> = {};
  let userShape: Record<string, unknown> | undefined;

  const ctx = {
    Type: options.type,
    id,
    env,
    shape: () => userShape!,
    get: (key: string) =>
      Effect.serviceOption(WorkerEnvironment).pipe(
        Effect.map(Option.getOrUndefined),
        // Key is already canonical (see RuntimeContext.sanitizeKey). Read
        // straight from `WorkerEnvironment` — see `unpackEnvValue` for why
        // this must never resolve through `Config.String`.
        Effect.map((env) => unpackEnvValue(env?.[key])),
      ) as any,
    set: (key: string, output: Output.Output) =>
      Effect.sync(() => {
        // `packEnvValueKeepRedacted` keeps the Redacted wrapper on the
        // outside so the put-worker loop can deploy secrets via
        // `secret_text` instead of leaking them as `plain_text`, while the
        // inner marker lets the runtime `get` accessor rebuild the wrapper
        // after Cloudflare hands the binding back as a plain string.
        env[key] = output.pipe(Output.map(packEnvValueKeepRedacted));
        return key;
      }),
    serve: <Req = never>(
      handler: HttpEffect<Req> | Effect.Effect<HttpEffect<Req>>,
      options?: { shape?: Record<string, unknown> },
    ) => {
      const shape = options?.shape;
      // Capture the rest of the user's default-export shape so `exports`
      // can expose it as RPC methods on the deployed `WorkerEntrypoint`
      // subclass — see `__rpc__` below. Handler methods (`fetch`,
      // `scheduled`, `email`, …) are events, not RPC methods.
      if (shape) {
        userShape = Object.fromEntries(
          Object.entries(shape).filter(([key]) => !isExportedHandlerMethod(key)),
        );
      }
      // The shape's `connect` handler (inbound TCP) and event handlers run
      // in the same context as `fetch`; their requirements are the shape's
      // `Req` too.
      const connect = shape?.connect as Parameters<typeof makeConnectHandler>[0] | undefined;
      return Effect.all(
        [
          ctx.listen(makeRequestHandler(handler)),
          ...(typeof connect === "function" ? [ctx.listen(makeConnectHandler(connect))] : []),
          ...EventHandlerMethods.filter((type) => shape?.[type] != null).map((type) =>
            ctx.listen(makeShapeEventHandler(type, shape![type])),
          ),
        ],
        { discard: true },
      ) as Effect.Effect<void, never, Req>;
    },
    listen: ((handler: FunctionListener | Effect.Effect<FunctionListener>) =>
      Effect.gen(function* () {
        // Listeners (`cron`, `email`, queue consumers, webhook routes) are
        // registered inside the Worker's init effect, so their requirements
        // are met by whatever init provided to itself. Capture that context
        // and run each of the handler's events in it, minus what the bridge
        // supplies per event. During plan, Init's `ConfigProvider` is
        // Platform's config interceptor; handlers always read config through
        // the bridge's runtime provider.
        const services = (yield* Effect.context<never>()).pipe(
          Context.omit(
            ConfigProvider.ConfigProvider,
            EventLifetime,
            Layer.CurrentMemoMap,
            Logger.CurrentLoggers,
            RuntimeContext,
            Scope.Scope,
            Tracer.ParentSpan,
            Tracer.Tracer,
            ...(options.eventServices ?? []),
          ),
        );
        const withServices =
          (listener: FunctionListener): FunctionListener =>
          (event) => {
            const eff = listener(event);
            return Effect.isEffect(eff) ? Effect.provide(eff, services) : eff;
          };
        listeners.push(
          Effect.isEffect(handler)
            ? handler.pipe(Effect.provide(services), Effect.map(withServices))
            : Effect.succeed(withServices(handler)),
        );
      })) as any as FunctionContext["listen"],
    export: (name: string, value: any) =>
      Effect.sync(() => {
        exports[name] = value;
      }),
    exported: (name: string) => name in exports,
    hostServices: options.hostServices,
    planServices: Layer.mergeAll(Layer.succeed(WorkerEnvironment, {})),
    exports: Effect.gen(function* () {
      const handlers = yield* Effect.all(listeners, {
        concurrency: "unbounded",
      });
      const services = yield* Effect.context();

      const dispatch =
        (type: WorkerEvent["type"]) =>
        (request: any, env: unknown, context: cf.ExecutionContext) => {
          const event: WorkerEvent = {
            kind: "Cloudflare.Workers.WorkerEvent",
            type,
            input: request,
            env,
            context,
          };
          const effects: Effect.Effect<unknown>[] = [];
          for (const handler of handlers) {
            const eff = handler(event);
            if (Effect.isEffect(eff)) {
              effects.push(eff);
            }
          }
          if (effects.length === 1) {
            return [effects[0], services];
          }
          if (effects.length > 1) {
            return [
              Effect.all(effects, { concurrency: "unbounded" }).pipe(
                Effect.map((results) => {
                  for (const result of results) {
                    if (result instanceof Response) return result;
                  }
                  return results[results.length - 1];
                }),
              ),
              services,
            ];
          }
          return [
            Effect.die(new Error(`No event handler found for event type '${type}'`)),
            services,
          ];
        };

      // RPC method dispatchers — one per non-handler method on the user's
      // shape. Each dispatcher is invoked by the WorkerEntrypoint bridge
      // as `dispatcher(args, ctx)`: `args` are the user-facing call args,
      // `ctx` is the `this.ctx` that Cloudflare hands the bridge per RPC
      // request. The dispatcher runs the user effect with the same runtime
      // layer the fetch path uses, then envelope-encodes the result so
      // `Effect.fail` round-trips as `RpcErrorEnvelope` and `Stream` as
      // `RpcStreamEnvelope` (consumers wrap the binding with
      // `toRpcAsync`/`bindWorker` to decode).

      return {
        ...exports,
        default: Object.fromEntries(
          ExportedHandlerMethods.map((method) => [method, dispatch(method)]),
        ),
      };
    }),
  };
  return ctx;
};
