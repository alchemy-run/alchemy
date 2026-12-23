/**
 * A Durable Object for each session of a process.
 *
 * @module
 */
import { hostNamespaceOf } from "@alchemy.run/cloudflare/Workers/DurableObject";
import {
  layerObjectHost,
  connectObject,
  type ObjectHostOptions,
} from "@alchemy.run/cloudflare/Workers/ObjectHost";
import { Worker } from "@alchemy.run/cloudflare/Workers/Worker";
import * as Output from "alchemy/Output";
import { escapeKey } from "alchemy/RuntimeContext";
import { ObjectHost, unwrapDefects } from "alchemy/Workers/ObjectHost";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ObjectSessions, processBinding } from "../Host.ts";
import { HostedTypeId, type ProcessTag, type ProcessService } from "../Process.ts";

/**
 * Host a process on Cloudflare Durable Objects: each session in an object
 * of its own, named after the session's key. Give it the process's Layer
 * with everything a session needs (its harness, model, tools, and the
 * Domain models its prose mentions). It gives back the same process:
 * `get(key)` is a handle on that session's object, and each call is an RPC
 * to it.
 *
 * The Worker that provides it declares one Durable Object class per
 * process, `<Name>Process`. Each object builds the Layer for itself, so a
 * harness opens on that object's storage and alarm, and a session carries
 * on after its object is evicted.
 *
 * The Worker is the entrypoint, so there is no name and no `main` to give.
 * Props, when you pass them first, say where Cloudflare keeps the objects
 * (`jurisdiction`, `locationHint`). To move the sessions to another
 * platform, give the same Layer to `AIRivet.DurableObjectSessions` or `AICluster.EntitySessions`.
 *
 * The Layer may need the process it provides, as a Domain model whose
 * policy holds it does: this provides it, inside each object and out.
 *
 * ### Hosting a process
 * **Example:** A Durable Object for each session
 * ```typescript
 * import * as AI from "@alchemy.run/ai";
 * import * as AICloudflare from "@alchemy.run/ai/Cloudflare";
 * import * as Pi from "@alchemy.run/pi";
 * import * as PiCloudflare from "@alchemy.run/pi/Cloudflare";
 * import * as Layer from "effect/Layer";
 * import { EngineerLive } from "./Engineer.process.ts";
 * import { Smart, SmartLive } from "./Models.ts";
 *
 * const Harness = Layer.mergeAll(Pi.HarnessLive, Pi.CodingTools, AI.DefaultModel(Smart)).pipe(
 *   Layer.provide(Layer.mergeAll(PiCloudflare.DurableObjectStorage, SmartLive)),
 * );
 *
 * export const EngineerSessions = AICloudflare.DurableObjectSessions(
 *   EngineerLive.pipe(Layer.provide(Harness)),
 * );
 * ```
 *
 * ### With a Domain model
 * A model whose policy holds the process needs it, and the process's prose
 * needs the model. Leave the model needing the process, give it to the
 * prose, and provide the hosted process to the model.
 *
 * **Example:** A model and the process it hands work to
 * ```typescript
 * const WorkshopLive = Workshop.layer(TaskWorkLive).pipe(
 *   Layer.provide(DomainCloudflare.layerDurableObjects()),
 * );
 *
 * const EngineerSessions = AICloudflare.DurableObjectSessions(
 *   EngineerLive.pipe(Layer.provide(Layer.mergeAll(Harness, WorkshopLive))),
 * );
 *
 * export const Live = WorkshopLive.pipe(Layer.provideMerge(EngineerSessions));
 * ```
 *
 * ### Reaching a session
 * Whatever the hosted Layer is provided to holds the process's client. Each
 * call goes to the object of the session it names.
 *
 * **Example:** Send a session work, and read what it did
 * ```typescript
 * const engineer = yield* Engineer;
 * const session = engineer.get(taskId);
 *
 * yield* session.send("Rename the config flag.", { requestId: "start" });
 * // `live` is the answer so far and the tools that are running.
 * const { status, queued, live } = yield* session.status;
 * const page = yield* session.history({ after: lastSeq, take: 100 });
 * ```
 *
 * ### Pushing a session to a browser
 * `serve` answers a WebSocket upgrade with a socket the session's object
 * holds. The object pushes every event to it, and hibernates with the
 * socket open while the session is idle.
 *
 * **Example:** Serve a session from the Worker
 * ```typescript
 * const engineer = yield* Engineer;
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     const request = yield* HttpServerRequest;
 *     const id = new URL(request.url, "http://api").pathname.slice("/sessions/".length);
 *     return yield* engineer.get(id).serve(request);
 *   }).pipe(Effect.orDie),
 * };
 * ```
 *
 * **Example:** Follow it from the page
 * ```typescript
 * import * as SessionClient from "@alchemy.run/ai/SessionClient";
 *
 * yield* SessionClient.events(`/sessions/${id}`, { after: lastSeq }).pipe(
 *   Stream.runForEach((event) => Effect.log(event.type)),
 * );
 * ```
 *
 * @layer
 * @provides AI.Process
 * @peer @alchemy.run/cloudflare
 */
export const DurableObjectSessions: {
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, E, Exclude<R, A> | Worker>;
  <A, E, R>(
    props: ObjectHostOptions,
    layer: Layer.Layer<A, E, R>,
  ): Layer.Layer<A, E, Exclude<R, A> | Worker>;
} = <A, E, R>(
  ...args: [Layer.Layer<A, E, R>] | [ObjectHostOptions, Layer.Layer<A, E, R>]
): Layer.Layer<A, E, Exclude<R, A> | Worker> => {
  const [props, layer] = args.length === 1 ? [undefined, args[0]] : args;
  return ObjectSessions(layer).pipe(Layer.provide(layerObjectHost(props)));
};

/**
 * Bind a process hosted by DurableObjectSessions on another Worker. Share
 * the process tag between Workers and provide the model, tools and harness
 * only on the host. Session calls and socket upgrades go to the same objects.
 *
 * ### Calling hosted sessions
 * **Example:** Reach another Worker's sessions
 * ```ts
 * const Sessions = RemoteDurableObjectSessions(Engineer, Worker.ref("Agents"));
 * ```
 * @layer
 * @provides AI.Process
 * @peer @alchemy.run/cloudflare
 */
export const RemoteDurableObjectSessions = <Service, Name extends string, As, R>(
  process: ProcessTag<Service, Name, As>,
  host: Effect.Effect<Worker, never, R>,
  options?: ObjectHostOptions,
) =>
  Layer.effect(
    process,
    Effect.gen(function* () {
      const className = processBinding(process.processName);
      // Two processes on two hosts can have one class name, so the binding has its own.
      // A process hosted here has a binding that ends in `Process`, never in `_`.
      const name = "RemoteProcess_" + escapeKey(process.processName) + "_";
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const worker = yield* Worker;
        const scriptName = (yield* host).workerName;
        yield* Output.claimTarget(
          worker,
          name,
          scriptName,
          `Reach the sessions of ${process.processName} on one host, or from different Workers.`,
        );
        yield* worker.bind`${name}`({
          bindings: [
            {
              type: "durable_object_namespace",
              name,
              className,
              scriptName,
              hostNamespace: hostNamespaceOf(scriptName, className),
            },
          ],
        });
      }
      const namespace = (yield* ObjectHost).lookup?.(name);
      if (globalThis.__ALCHEMY_RUNTIME__ && !namespace)
        return yield* Effect.die(new Error(`Missing Durable Object binding ${name}`));
      return process[HostedTypeId].client({
        call: (key, method, ...args) =>
          unwrapDefects(namespace!.getByName(key).call!(key, method, args)),
        connect: (key, attachment) => connectObject(namespace!, key, attachment),
      }) as ProcessService<As>;
    }),
  ).pipe(Layer.provide(layerObjectHost(options)));
