import type * as cf from "@cloudflare/workers-types";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { framed, HOST } from "../../CapabilityGraph.ts";
import type { RpcErrorClass } from "../../Rpc.ts";
import { effectClass, taggedFunction } from "../../Util/effect.ts";
import { asEffect } from "../../Util/types.ts";
import {
  exportDurableObjectClass,
  resolveDurableObjectNamespace,
  type DurableObjectHostLike,
} from "../DurableObject.ts";
/**
 * The Durable Object class declaration shared by every engine whose
 * Workers run on workerd (Cloudflare, a workerd cluster): the inline, class
 * and tagged forms, the binding each registers on its hosting Worker, and
 * the namespace `yield*` returns. An engine supplies its Worker, its state
 * service, and the binding it records for a class.
 *
 * @internal
 */
import { HostedExport } from "../HostedExport.ts";
import type { RpcStubOptions } from "./RpcStub.ts";

/** The props a class declaration carries, whatever the engine. */
export interface DurableObjectClassProps {
  readonly className?: string | undefined;
  readonly errors?: ReadonlyArray<RpcErrorClass> | undefined;
}

/** What a binding is made for: a class this Worker hosts, or one another script does. */
export interface DurableObjectBindingTarget<Host, ClassProps, Hosting> {
  readonly host: Host;
  /** The binding's name in `env`: the class's logical id. */
  readonly namespace: string;
  /** The physical class name. */
  readonly className: string;
  /** The script that hosts the class, when it is not this Worker. */
  readonly scriptName: unknown;
  readonly transferredFrom: unknown;
  readonly classProps: ClassProps | undefined;
  readonly hosting: Hosting;
}

export interface DurableObjectClassEngine<
  Host extends DurableObjectHostLike,
  ClassProps extends DurableObjectClassProps,
  Hosting,
> {
  /** The engine's type id, stamped on every namespace (`kind`, `Type`). */
  readonly typeId: string;
  /** The service a class's outer Effect reads its own namespace from. */
  readonly scope: Context.ServiceClass<any, any, any>;
  /** The Worker whose Construction phase is running. */
  readonly host: Effect.Effect<Host, never, any>;
  /** The engine's Durable Object state service, and the one a plan runs with. */
  readonly state: Context.Key<any, any>;
  readonly planState: () => unknown;
  /** Wrap a native stub in an Effect RPC client. */
  readonly stub: (stub: unknown, options: RpcStubOptions) => unknown;
  /**
   * What the class binds onto its host, or `undefined` to bind nothing (a
   * class a host declares only while its objects move out).
   */
  readonly binding: (target: DurableObjectBindingTarget<Host, ClassProps, Hosting>) => unknown;
  /** Engine-specific fields of a namespace (its id, a jurisdiction view). */
  readonly extend: (input: {
    readonly target: DurableObjectBindingTarget<Host, ClassProps, Hosting>;
    readonly native: cf.DurableObjectNamespace | undefined;
    readonly wrap: (native: cf.DurableObjectNamespace | undefined) => unknown;
  }) => Record<string, unknown>;
  /** The declaration of the props-only form: a class an async Worker exports. */
  readonly external: (name: string, props: ClassProps | undefined) => unknown;
  /** The script name of the Worker a `from(worker)` names. */
  readonly scriptNameOf: (worker: unknown) => unknown;
  /** Whether `from(worker)` names the Worker whose Construction phase is running. */
  readonly isSelf?: ((worker: unknown) => boolean) | undefined;
}

export const makeDurableObjectClass = <
  Host extends DurableObjectHostLike,
  ClassProps extends DurableObjectClassProps,
  Hosting,
>(
  engine: DurableObjectClassEngine<Host, ClassProps, Hosting>,
) => {
  const DurableObject: any = taggedFunction(engine.scope, function (...args: any[]) {
    if (args.length === 0) {
      return (name: string, propsOrImpl?: any) => DurableObject(name, propsOrImpl, true);
    }
    const namespace: string = args[0];
    const isClassForm = args[2] === true;
    // The inline Effect form takes its props before the implementation:
    // `DurableObject(name, props, impl)`.
    const inlineWithProps = Effect.isEffect(args[2]);
    const propsOrImpl = inlineWithProps ? args[2] : args[1];
    const hosting = ((inlineWithProps ? args[3] : undefined) ?? {}) as Hosting;
    const tag = Context.Service(namespace);

    // Class-form declarations (`DurableObject<Self>()("Name", props?)`) can
    // carry props: `errors` so stubs decode the declared RPC error classes,
    // and `className` so the physical class keeps a name that differs from
    // the logical id (the binding's name in `env`). Every place the physical
    // name flows reads `className`: the binding, the namespace accessor, the
    // export the generated entry turns into `export class <className>`, and
    // the bridge's lookup of that export.
    const classProps: ClassProps | undefined = inlineWithProps
      ? (args[1] as ClassProps)
      : isClassForm && !Effect.isEffect(propsOrImpl)
        ? (propsOrImpl as ClassProps | undefined)
        : undefined;
    const className = classProps?.className ?? namespace;

    const binding = (
      scriptName?: unknown,
      transferredFrom?: unknown,
      errors?: ReadonlyArray<RpcErrorClass>,
      protocol: "envelope" | "direct" = scriptName === undefined ? "envelope" : "direct",
    ) =>
      Effect.gen(function* () {
        const host = yield* engine.host;
        const target: DurableObjectBindingTarget<Host, ClassProps, Hosting> = {
          host,
          namespace,
          className,
          scriptName,
          transferredFrom,
          classProps,
          hosting,
        };

        const data = engine.binding(target);
        if (data !== undefined) yield* host.bind`${namespace}`(data);

        // `undefined` at plan time — every method is only called at runtime.
        const native = yield* resolveDurableObjectNamespace<cf.DurableObjectNamespace>(namespace);

        // A function because an engine's views (a jurisdiction) wrap the
        // sub-namespace they return.
        // Calls carry their metadata (the caller's trace context) in the
        // protocol envelope only to a host known to run Alchemy's bridge: this
        // Worker's own classes, or an Effect Worker this stack deploys. Any
        // other host may be plain JS, so its calls carry only the caller's
        // arguments.
        const stubOptions = { errors, protocol, service: className };
        const wrap = (ns: cf.DurableObjectNamespace | undefined): any => ({
          // `kind` + `scriptName`/`transferredFrom` let a namespace passed in
          // a Worker's `env` bind as the `durable_object_namespace` it is.
          kind: engine.typeId,
          scriptName,
          transferredFrom,
          Type: engine.typeId,
          LogicalId: namespace,
          name: namespace,
          getByName: (name: string, options?: cf.DurableObjectNamespaceGetDurableObjectOptions) =>
            engine.stub(ns!.getByName(name, options), {
              ...stubOptions,
              renew: () => ns!.getByName(name, options),
            }),
          newUniqueId: () => ns!.newUniqueId(),
          idFromName: (name: string) => ns!.idFromName(name),
          idFromString: (id: string) => ns!.idFromString(id),
          get: (
            id: cf.DurableObjectId,
            options?: cf.DurableObjectNamespaceGetDurableObjectOptions,
          ) =>
            engine.stub(ns!.get(id, options), {
              ...stubOptions,
              renew: () => ns!.get(id, options),
            }),
          ...engine.extend({ target, native: ns, wrap }),
        });

        return wrap(native);
      });

    const make = Effect.fn(function* (impl: Effect.Effect<Effect.Effect<any>, never, any>) {
      // Register the local binding (no `scriptName`) and obtain the
      // namespace handle. We provide this same handle as the engine's scope
      // to the user's constructor effect and also return it so a
      // `Layer.effect(tag, make(impl))` Layer resolves the tag to a concrete
      // namespace value.
      const self = yield* binding(
        undefined,
        (classProps as { transferredFrom?: unknown } | undefined)?.transferredFrom,
        classProps?.errors,
      );
      // Built as a host, so a plan lists what it runs (its processes) under it.
      const constructor = framed(
        HOST,
        namespace,
      )(impl).pipe(Effect.provideService(engine.scope, self));
      // Exports are keyed by physical class name: the generated entry emits
      // `export class <key>` and the bridge resolves its export by that key.
      yield* exportDurableObjectClass(
        yield* engine.host,
        className,
        constructor as any,
        // during plan time, the constructor is evaluated with a mock
        // state to trigger discovery of bindings
        Context.make(engine.state, engine.planState()),
      );
      return self;
    });

    if (!isClassForm && !inlineWithProps && !Effect.isEffect(args[1])) {
      // this is an in-line, async only class (no implementation, props only)
      return engine.external(namespace, args[1] as ClassProps | undefined);
    } else if (Effect.isEffect(propsOrImpl)) {
      // inline Effect class
      return class extends effectClass(
        Effect.tap(
          binding(
            undefined,
            (classProps as { transferredFrom?: unknown } | undefined)?.transferredFrom,
            classProps?.errors,
          ),
          () =>
            make(propsOrImpl as any).pipe(
              // everything is lazy, so this should build a proper mock
              Effect.provideService(engine.state, engine.planState()),
            ),
        ),
      ) {
        static readonly [HostedExport] = className;
      };
    } else {
      // Tagged Effect class. Yielding the class resolves the `tag`, which
      // forces the `CounterLive` Layer (built by `Counter.make(impl)`) to
      // run so `worker.export(className, …)` is invoked — without this,
      // the class would never be registered with the Worker's exports
      // map and the deployed bundle would have no class to instantiate.
      return class extends effectClass(tag as Effect.Effect<any, never, any>) {
        static readonly [HostedExport] = className;
        static make = (impl: Effect.Effect<Effect.Effect<any>, never, any>) =>
          Layer.effect(tag, make(impl));

        static from = (worker: unknown) => {
          // Resolve `worker` to an Effect that yields the actual Worker
          // instance (or a plain string scriptName).
          //
          // A class produced by `Worker<T>()(...)` exposes `asEffect()`
          // returning the Self tag — yielding that tag resolves to the live
          // Worker instance whose name is a `PropExpr`, which is what we
          // need so the engine can:
          //   1) Track WorkerB → WorkerA as a binding-level upstream
          //      dependency (so WorkerA reconciles first).
          //   2) Persist `scriptName` as a real value (not `undefined`)
          //      on the cross-script binding so the host can detect it and
          //      skip emitting class migrations for the foreign class.
          // Plain Effects and string literals are passed through as-is.
          // An Effect Worker class (or `Self`) hosts this class through its
          // Effect implementation, so its bridge reads the protocol envelope.
          // A script name, a `Config`, or an async-form Worker may host it as
          // plain JS.
          const protocol =
            typeof worker === "function" || engine.isSelf?.(worker) === true
              ? "envelope"
              : "direct";
          const resolved: Effect.Effect<unknown, any, any> =
            typeof worker === "string" ? Effect.succeed(worker) : asEffect(worker as any);

          return resolved.pipe(
            Effect.flatMap((w) =>
              binding(
                typeof w === "string" ? w : engine.scriptNameOf(w),
                undefined,
                classProps?.errors,
                protocol,
              ),
            ),
          );
        };
      };
    }
  });
  return DurableObject;
};
