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
import * as Option from "effect/Option";
import {
  isRpcRequest,
  methodOfRpcRequestMethod,
  rpcRequestMethod,
  rpcParentOf,
  RpcUnsupportedVersion,
  SUPPORTED_RPC_VERSIONS,
} from "../../Rpc.ts";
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
const terminal = Layer.unwrap(
  Effect.sync(() =>
    typeof globalThis.process?.stdin?.once === "function" ? NodeTerminal.layer : Layer.empty,
  ),
);
const platformServices = Layer.provideMerge(
  NodeChildProcessSpawner.layer,
  Layer.mergeAll(NodeFileSystem.layer, NodeCrypto.layer, NodePath.layer, NodeStdio.layer, terminal),
);

export const workerdBuildOptions: SharedBuildOptions = {
  platform: Layer.mergeAll(
    platformServices,
    FetchHttpClient.layer,
    SecureRandom.layerWebCrypto,
    // TODO(sam): wire this up to telemetry more directly
    Logger.layer([Logger.consolePretty()]),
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
  // The Worker's logical id, which callers name its methods' spans after.
  const serviceOf = (built: WorkerBuild<any, Runtime>): string | undefined =>
    built.runtimeContext?.id;
  if (options.prewarm) prewarmExport("default", build);

  class WorkerBridge extends Base {
    constructor(
      public readonly ctx: any,
      public readonly env: any,
    ) {
      super(ctx, env);
      // The protocol's envelope methods: `~alchemy/rpc/<method>` carries the
      // method's arguments and the call's metadata, so the caller's trace
      // context never mixes into the arguments.
      const request = (method: string) => (envelope: unknown) => {
        if (!isRpcRequest(envelope) || envelope.method !== method) {
          return Promise.reject(
            new Error(`"${rpcRequestMethod(method)}" takes one RpcRequest for "${method}"`),
          );
        }
        if (!SUPPORTED_RPC_VERSIONS.includes(envelope.v)) {
          return Promise.reject(
            new RpcUnsupportedVersion({ version: envelope.v, supported: SUPPORTED_RPC_VERSIONS }),
          );
        }
        // The caller's span parents the method outright: any span the
        // event already has is this callee's own, not one derived from it.
        const parent = rpcParentOf(envelope.meta);
        return this.event(
          (built) =>
            [
              Option.match(parent, {
                onNone: () =>
                  dispatchRpcMethod(built.shape(), method, envelope.args, serviceOf(built)),
                onSome: (span) =>
                  Effect.withParentSpan(
                    dispatchRpcMethod(built.shape(), method, envelope.args, serviceOf(built)),
                    span,
                  ),
              }),
              Context.empty(),
            ] as const,
          handleRpcExit,
        );
      };
      return new Proxy(this, {
        get: (target, prop) => {
          const requested = methodOfRpcRequestMethod(prop);
          if (requested !== undefined) return request(requested);
          if (typeof prop !== "string" || prop in target) return (target as any)[prop];
          return (...args: unknown[]) =>
            target.event(
              (built) =>
                [
                  dispatchRpcMethod(built.shape(), prop, args, serviceOf(built)),
                  Context.empty(),
                ] as const,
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
        // The protocol's envelope methods, as the default entrypoint serves
        // them (see `makeWorkerBridge`). Spans are named after the entrypoint.
        const request = (method: string) => (envelope: unknown) => {
          if (!isRpcRequest(envelope) || envelope.method !== method) {
            return Promise.reject(
              new Error(`"${rpcRequestMethod(method)}" takes one RpcRequest for "${method}"`),
            );
          }
          if (!SUPPORTED_RPC_VERSIONS.includes(envelope.v)) {
            return Promise.reject(
              new RpcUnsupportedVersion({ version: envelope.v, supported: SUPPORTED_RPC_VERSIONS }),
            );
          }
          const parent = rpcParentOf(envelope.meta);
          return this.event((built) => {
            const call = dispatchRpcMethod(built.export.shape, method, envelope.args, exportName);
            return [
              Option.isSome(parent) ? Effect.withParentSpan(call, parent.value) : call,
              built.export.services,
            ] as const;
          }, handleRpcExit);
        };
        return new Proxy(this, {
          get: (target, prop) => {
            const requested = methodOfRpcRequestMethod(prop);
            if (requested !== undefined) return request(requested);
            if (typeof prop !== "string" || prop in target) return (target as any)[prop];
            return (...args: unknown[]) =>
              target.event(
                (built) =>
                  [
                    dispatchRpcMethod(built.export.shape, prop, args, exportName),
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
