import type { RuntimeContext } from "alchemy/RuntimeContext";
import { type Namespace, type ObjectImpl, ObjectHost, type Stub } from "alchemy/Workers/ObjectHost";
import { makeWorkerdObjectHost } from "alchemy/Workers/Workerd/ObjectHost";
import * as Effect from "effect/Effect";
import type { HttpServerRequest } from "effect/http/HttpServerRequest";
import type * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import { DurableObjectCallbacks } from "./AlarmCallback.ts";
import { DurableObject, type DurableObjectProps } from "./DurableObject.ts";
import { DurableObjectState } from "./DurableObjectState.ts";
import { makeRpcStub } from "./Rpc.ts";
import type { Worker } from "./Worker.ts";
import { WorkerEnvironment } from "./WorkerRuntime.ts";

/** A class's namespace, as a host hands it to what it hosts. */
export interface DurableObjectHostNamespace {
  readonly getByName: (name: string) => Stub & {
    readonly fetch: (
      request: HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, unknown>;
  };
}

type DurableObjectHostImpl = Effect.Effect<
  Effect.Effect<Record<string, unknown>, never, DurableObjectState | RuntimeContext | Scope.Scope>,
  never,
  DurableObjectState
>;

// The inline form of `Workerd.DurableObject` is typed for single-stage
// implementations; a host declares the two-stage form it runs.
const declareHostClass = DurableObject as unknown as (
  name: string,
  props: DurableObjectProps,
  impl: DurableObjectHostImpl,
) => Effect.Effect<DurableObjectHostNamespace, never, Worker>;

const { onDurableObject } = makeWorkerdObjectHost({
  state: DurableObjectState,
  callbacks: DurableObjectCallbacks,
});

/**
 * Objects on a workerd pool. Every class declared on it is a Durable Object
 * class of the Worker that provides the Layer, and each object is one
 * Durable Object, with its own storage and alarm.
 *
 * `@alchemy.run/domain/Workerd` is built on it. Provide it yourself only to
 * put something of your own on the same contract.
 *
 * @layer
 * @provides ObjectHost
 */
export const layerObjectHost = (): Layer.Layer<ObjectHost, never, Worker> =>
  Layer.effect(
    ObjectHost,
    Effect.gen(function* () {
      // The Worker the classes are declared on: this Layer's.
      const worker = yield* Effect.context<Worker>();
      // The Worker's bindings, at runtime: see `lookup`.
      const env = Option.getOrUndefined(yield* Effect.serviceOption(WorkerEnvironment));
      return ObjectHost.of({
        declare: (name: string, impl: ObjectImpl) =>
          declareHostClass(name, {}, onDurableObject(impl) as DurableObjectHostImpl).pipe(
            Effect.map((namespace): Namespace => namespace),
            Effect.provideContext(worker),
          ),
        lookup: (name) => {
          const namespace = (env as Record<string, any> | undefined)?.[name];
          return namespace !== undefined && typeof namespace.getByName === "function"
            ? ({
                getByName: (key: string) =>
                  makeRpcStub(namespace.getByName(key), {
                    service: name,
                    renew: () => namespace.getByName(key),
                  }),
              } as Namespace)
            : undefined;
        },
      });
    }),
  );
