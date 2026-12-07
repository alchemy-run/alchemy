import { RuntimeContext } from "alchemy/RuntimeContext";
import { effectClass } from "alchemy/Util/effect";
import { EventLifetime } from "alchemy/Workers/EventLifetime";
import type { EntrypointExport } from "alchemy/Workers/Workerd/WorkerBridge";
import type { ConfigError } from "effect/Config";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Scope from "effect/Scope";
import * as Tracer from "effect/Tracer";
import { Worker, type WorkerShape } from "./Worker.ts";
import { WorkerExecutionContext } from "./WorkerRuntime.ts";

export type { EntrypointExport } from "alchemy/Workers/Workerd/WorkerBridge";

const TypeId = "Cloudflare.Entrypoint";

export const isEntrypointExport = (value: unknown): value is EntrypointExport =>
  typeof value === "object" && (value as { kind?: unknown } | null)?.kind === "entrypoint";

/** What `yield* MyEntrypoint` returns inside the Worker that exports it. */
export interface EntrypointHandle<Shape = unknown> {
  readonly Type: typeof TypeId;
  /** The class name the Worker's bundle exports the entrypoint under. */
  readonly name: string;
  /** @internal phantom */
  readonly Shape?: Shape;
}

/** The declaration returned by `Cloudflare.Entrypoint<Self>()(name, impl)`. */
export type EntrypointDeclaration<Self, Shape, Req> = Effect.Effect<
  EntrypointHandle<Self>,
  ConfigError,
  Worker | Req
> & {
  new (_: never): Shape;
};

export interface EntrypointClass {
  <Self>(): <Shape extends WorkerShape, Req = never>(
    name: string,
    impl: Effect.Effect<Shape, ConfigError, Req>,
  ) => EntrypointDeclaration<Self, Shape, Req>;
}

/**
 * A named `WorkerEntrypoint` class implemented with Effect, exported by an
 * Effect-native Worker next to its default export.
 *
 * Workers expose more than their default export: every named
 * `WorkerEntrypoint` class the main module exports is an entrypoint of its
 * own, with its own handlers, RPC methods and `ctx.props`. Some APIs only
 * take a separate class: a dynamic Worker's `globalOutbound`, a loopback
 * stub with its own `ctx.props` (`ctx.exports.Name({ props })`), or a
 * service binding another Worker scopes to one entrypoint with
 * `Cloudflare.WorkerEntrypoint(worker, "Name")`.
 *
 * Declare it like a Durable Object: an init Effect that returns the
 * entrypoint's `fetch` (and `connect`) handlers and RPC methods, then
 * `yield*` it in the Worker's init. Alchemy exports the class from the
 * Worker's bundle under `name`. Init runs once per isolate, alongside the
 * Worker's own; each call gets its own request scope, and
 * `Cloudflare.WorkerExecutionContext` holds the call's `ctx.props`.
 *
 * ### Declaring an Entrypoint
 * **Example:** A named entrypoint with a fetch handler and an RPC method
 * ```typescript
 * export class Gateway extends Cloudflare.Entrypoint<Gateway>()(
 *   "Gateway",
 *   Effect.gen(function* () {
 *     const ctx = yield* Cloudflare.WorkerExecutionContext;
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const { tenant } = yield* ctx.props;
 *         return HttpServerResponse.text(`tenant: ${String(tenant)}`);
 *       }),
 *       greet: (name: string) => Effect.succeed(`hello ${name} from Gateway`),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Export it from the Worker
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // exports `class Gateway extends WorkerEntrypoint` from the bundle
 *     yield* Gateway;
 *     return {
 *       fetch: Effect.succeed(HttpServerResponse.text("default")),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * ### Calling the Entrypoint
 * **Example:** Mint a loopback stub with props
 * ```typescript
 * // inside one of the Worker's handlers
 * const ctx = yield* Cloudflare.WorkerExecutionContext;
 * const gateway = yield* ctx.exports.Gateway({ props: { tenant: "acme" } });
 * const response = yield* gateway.fetch(HttpClientRequest.get("http://gateway/"));
 * ```
 *
 * **Example:** Bind it from another Worker
 * ```typescript
 * const caller = yield* Cloudflare.Worker("Caller", {
 *   main: "./src/caller.ts",
 *   env: {
 *     GATEWAY: Cloudflare.WorkerEntrypoint<Gateway>(api, "Gateway"),
 *   },
 * });
 * ```
 *
 * ### Using Bindings
 * The entrypoint's init runs in the Worker's init, so what it binds (a
 * Durable Object namespace, a bucket, a secret) is bound on the Worker that
 * exports it.
 *
 * **Example:** An entrypoint that calls a Durable Object
 * ```typescript
 * export class Counters extends Cloudflare.Entrypoint<Counters>()(
 *   "Counters",
 *   Effect.gen(function* () {
 *     const counters = yield* Counter;
 *     return {
 *       increment: (name: string) => counters.getByName(name).increment(),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * @resource
 * @product Workers
 * @category Workers & Compute
 */
export const Entrypoint: EntrypointClass = (() =>
  (name: string, impl: Effect.Effect<Record<string, unknown>, ConfigError, any>) =>
    effectClass(
      Effect.gen(function* () {
        const worker = yield* Worker;
        const shape = yield* impl;
        // Handlers run with the services init resolved, minus what the bridge
        // supplies per call (the same set a Worker's own listeners leave out).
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
            WorkerExecutionContext,
          ),
        );
        yield* worker.export(name, {
          kind: "entrypoint",
          shape: shape ?? {},
          services,
        } satisfies EntrypointExport);
        return { Type: TypeId, name } satisfies EntrypointHandle;
      }),
    )) as any;
