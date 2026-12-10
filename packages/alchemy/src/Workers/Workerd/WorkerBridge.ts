/**
 * The workerd flavor of the Worker bridge, shared by every engine that runs
 * Workers-compatible bundles (Cloudflare today): the platform services a
 * workerd isolate builds its init against, and the `WorkerEntrypoint` class
 * that turns workerd's handler and JSRPC calls into Effect events over the
 * engine-invariant core in `../WorkerBridge.ts`.
 *
 * @internal
 */
import type * as cf from "@cloudflare/workers-types";
import * as NodeChildProcessSpawner from "@effect/platform-node/NodeChildProcessSpawner";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeStdio from "@effect/platform-node/NodeStdio";
import * as NodeTerminal from "@effect/platform-node/NodeTerminal";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import {
  prewarmExport,
  getWorkerExport,
  handleRpcExit,
  type SharedBuildOptions,
  type WorkerBuild,
  type WorkerRuntimeContextLike,
} from "../Worker.ts";
import { dispatchRpcMethod, processEvent } from "../WorkerBridge.ts";
import { makeRequestEffect } from "./HttpServer.ts";
import workerdModule from "./Module.ts";
import { fromWorkerdSocket, type TcpSocket } from "./Socket.ts";

/** workerd's `WorkerEntrypoint` (or `DurableObject`) base class. */
export type WorkerdEntrypointClass = abstract new (ctx: any, env: any) => object;

/** The platform services and environment record of a workerd isolate. */
// `NodeServices.layer`, except `NodeTerminal` is only built when
// `process.stdin` is usable: it calls `process.stdin.once` while it builds,
// and workerd's `process` has no `stdin` on compatibility dates before
// Node.js process v2.
const platformServices =
  globalThis.__ALCHEMY_WORKER_NODE_SERVICES__ === false
    ? Layer.empty
    : Layer.provideMerge(
        NodeChildProcessSpawner.layer,
        Layer.mergeAll(
          NodeFileSystem.layer,
          NodeCrypto.layer,
          NodePath.layer,
          NodeStdio.layer,
          Layer.unwrap(
            Effect.sync(() =>
              typeof globalThis.process?.stdin?.once === "function"
                ? NodeTerminal.layer
                : Layer.empty,
            ),
          ),
        ),
      );

export const workerdBuildOptions: SharedBuildOptions = {
  platform: Layer.mergeAll(
    platformServices,
    globalThis.__ALCHEMY_WORKER_HTTP_CLIENT__ === false ? Layer.empty : FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    // TODO(sam): wire this up to telemetry more directly
    globalThis.__ALCHEMY_WORKER_LOGGER__ === false
      ? Layer.empty
      : Logger.layer([Logger.consolePretty()]),
  ),
  env: workerdModule.pipe(Effect.map(({ env }) => env as Record<string, unknown>)),
};

export interface WorkerdWorkerBridgeOptions<Runtime extends WorkerRuntimeContextLike> {
  readonly entrypoint: any;
  readonly stack: { readonly name: string; readonly stage: string };
  readonly buildOptions: SharedBuildOptions;
  /**
   * Start the shared build while the entry module evaluates instead of on
   * the first event (see {@link prewarmExport}).
   */
  readonly prewarm?: boolean | undefined;
  /** The workerd handler methods the bridge installs (`fetch`, `queue`, …). */
  readonly handlers: readonly string[];
  /** Per-event services built from workerd's execution context and env. */
  readonly services: (
    context: cf.ExecutionContext,
    env: Record<string, unknown>,
    built: WorkerBuild<any, Runtime>,
  ) => Layer.Layer<never>;
}

/**
 * Makes the WorkerEntrypoint class and bridges to Effect handler and RPC
 * calls.
 */
export const makeWorkerBridge = <Runtime extends WorkerRuntimeContextLike>(
  Base: WorkerdEntrypointClass,
  options: WorkerdWorkerBridgeOptions<Runtime>,
) => {
  const { build } = getWorkerExport<any, Runtime>(
    {
      entrypoint: options.entrypoint,
      stack: options.stack,
      exportName: "default",
    },
    options.buildOptions,
  );
  if (options.prewarm) prewarmExport("default", build);

  class WorkerBridge extends Base {
    constructor(
      public readonly ctx: any,
      public readonly env: any,
    ) {
      super(ctx, env);
      return new Proxy(this, {
        get: (target, prop) => {
          if (typeof prop !== "string" || prop in target) return (target as any)[prop];
          return (...args: unknown[]) =>
            target.event(
              (built) => [dispatchRpcMethod(built.shape(), prop, args), Context.empty()] as const,
              handleRpcExit,
            );
        },
      });
    }

    event<T>(
      makeEffect: (
        built: WorkerBuild<any, Runtime>,
      ) => readonly [Effect.Effect<any, any, any>, Context.Context<never>],
      onExit: (
        exit: Parameters<typeof handleRpcExit>[0],
        lifetime: Parameters<typeof handleRpcExit>[1] & {},
      ) => Promise<T>,
    ): Promise<T> {
      return processEvent(build, {
        makeEffect,
        services: (built) => options.services(this.ctx, this.env, built),
        waitUntil: (promise) => this.ctx.waitUntil(promise),
        onExit,
      });
    }
  }

  // The handlers live on the prototype: native script validation detects
  // the handler set there, and a handler called over JS RPC (the local
  // runtime delivers `email` that way) must be a prototype method.
  for (const method of options.handlers) {
    Object.defineProperty(WorkerBridge.prototype, method, {
      value: function (this: WorkerBridge, input: any) {
        return this.event(
          (built) => built.export[method](input, this.env, this.ctx),
          settleHandlerExit,
        );
      },
      writable: true,
      configurable: true,
    });
  }
  return WorkerBridge;
};

const settleHandlerExit = (exit: Parameters<typeof handleRpcExit>[0]) =>
  exit._tag === "Success" ? Promise.resolve(exit.value) : Promise.reject(Cause.squash(exit.cause));

/**
 * The export record a named entrypoint registers on its Worker: the
 * handlers and RPC methods its init returned, and the services that init
 * ran with.
 */
export interface EntrypointExport {
  readonly kind: "entrypoint";
  readonly shape: Record<string, unknown>;
  readonly services: Context.Context<never>;
}

/**
 * Makes a factory of named `WorkerEntrypoint` classes: each bridges
 * workerd's `fetch`/`connect` handlers and JSRPC calls into the Effect
 * handlers a `{ kind: "entrypoint" }` export registered under its name.
 * Every class shares the Worker's one instance build.
 */
/**
 * The JSRPC method of every Effect entrypoint that makes a call on the same
 * entrypoint with the given `ctx.props`.
 */
export const ENTRYPOINT_WITH_PROPS = "__alchemy_with_props__";

export const makeEntrypointBridge =
  <Runtime extends WorkerRuntimeContextLike>(
    Base: WorkerdEntrypointClass,
    options: Omit<WorkerdWorkerBridgeOptions<Runtime>, "handlers">,
  ) =>
  (exportName: string) => {
    const { build } = getWorkerExport<EntrypointExport, Runtime>(
      {
        entrypoint: options.entrypoint,
        stack: options.stack,
        exportName,
      },
      options.buildOptions,
    );

    class EntrypointBridge extends Base {
      constructor(
        public readonly ctx: any,
        public readonly env: any,
      ) {
        super(ctx, env);
        return new Proxy(this, {
          get: (target, prop) => {
            if (typeof prop !== "string" || prop in target) return (target as any)[prop];
            return (...args: unknown[]) =>
              target.event(
                (built) =>
                  [
                    dispatchRpcMethod(built.export.shape, prop, args),
                    built.export.services,
                  ] as const,
                handleRpcExit,
              );
          },
        });
      }

      event<T>(
        makeEffect: (
          built: WorkerBuild<EntrypointExport, Runtime>,
        ) => readonly [Effect.Effect<any, any, any>, Context.Context<never>],
        onExit: (
          exit: Parameters<typeof handleRpcExit>[0],
          lifetime: Parameters<typeof handleRpcExit>[1] & {},
        ) => Promise<T>,
      ): Promise<T> {
        return processEvent(build, {
          makeEffect,
          services: (built) => options.services(this.ctx, this.env, built),
          waitUntil: (promise) => this.ctx.waitUntil(promise),
          onExit,
        });
      }

      // A caller picks the props of each call: a service binding's own props
      // are fixed when the caller deploys. The call is forwarded here rather
      // than made on a stub handed back, which local workerd cannot return
      // across Workers.
      [ENTRYPOINT_WITH_PROPS](props: Record<string, unknown>, method: string, args: unknown[]) {
        return this.ctx.exports[exportName]({ props })[method](...args);
      }

      fetch(request: cf.Request) {
        return this.event(
          (built) =>
            [
              Effect.isEffect(built.export.shape.fetch)
                ? makeRequestEffect(request, built.export.shape.fetch as any, this.ctx)
                : missingHandler(exportName, "fetch"),
              built.export.services,
            ] as const,
          settleHandlerExit,
        );
      }

      connect(socket: cf.Socket) {
        return this.event((built) => {
          const connect = built.export.shape.connect;
          return [
            typeof connect === "function"
              ? (connect as (socket: TcpSocket) => Effect.Effect<void>)(fromWorkerdSocket(socket))
              : missingHandler(exportName, "connect"),
            built.export.services,
          ] as const;
        }, settleHandlerExit);
      }
    }
    return EntrypointBridge;
  };

const missingHandler = (exportName: string, handler: string) =>
  Effect.die(
    new Error(
      `Entrypoint '${exportName}' has no '${handler}' handler. Return one from the entrypoint's init.`,
    ),
  );
