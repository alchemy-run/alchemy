import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { resolveName } from "../internal/Named.ts";
import type { Providers } from "../Providers.ts";

export interface NamespaceProps {
  /**
   * The namespace's name. Workers that bind the same name share the
   * namespace, and a namespace given another name starts empty.
   * @default a name from the stack, stage and logical id
   */
  name?: string;
}

export interface Namespace extends Resource<
  "Workerd.KV.Namespace",
  NamespaceProps,
  {
    /** The namespace's name, as every Worker that binds it names it. */
    namespaceName: string;
  },
  never,
  Providers
> {}

/**
 * A KV namespace on a workerd pool: a key-value store Workers reach through
 * a binding. workerd keeps a namespace in Durable Objects of its own, so a
 * read returns the latest write, and a namespace has the write throughput
 * of one object.
 *
 * A namespace is a name: it exists once a Worker that binds it is deployed,
 * and its data stays with the pool, in the cluster's bucket, when the
 * resource is removed.
 *
 * ### Creating a namespace
 * **Example:** A namespace for sessions
 * ```typescript
 * export const Sessions = Workerd.KV.Namespace("Sessions");
 * ```
 *
 * ### Reading and writing
 * **Example:** Binding it in a Worker
 * ```typescript
 * export default class Api extends Workerd.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const sessions = yield* Workerd.KV.ReadWriteNamespace(Sessions);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* sessions.put("user-42", "signed-in");
 *         return HttpServerResponse.text((yield* sessions.get("user-42")) ?? "none");
 *       }),
 *     };
 *   }).pipe(Effect.provide(Workerd.KV.ReadWriteNamespaceBinding)),
 * ) {}
 * ```
 *
 * @resource
 * @product KV
 * @category Storage & Databases
 */
export const Namespace = Resource<Namespace>("Workerd.KV.Namespace");

export const NamespaceProvider = () =>
  Provider.succeed(Namespace, {
    stables: ["namespaceName"],
    // A name is the resource's identity: given another, it is another one.
    diff: ({ news, output }) =>
      Effect.sync(() =>
        output !== undefined &&
        isResolved(news) &&
        news.name !== undefined &&
        news.name !== output.namespaceName
          ? ({ action: "replace" } as const)
          : undefined,
      ),
    reconcile: ({ id, news, output }) =>
      resolveName({ id, given: news.name, current: output?.namespaceName }).pipe(
        Effect.map((namespaceName) => ({ namespaceName })),
      ),
    delete: () => Effect.void,
  });
