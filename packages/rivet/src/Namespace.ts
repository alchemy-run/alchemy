import * as Namespaces from "@distilled.cloud/rivet/namespaces";
import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as HttpClientError from "effect/http/HttpClientError";
import type * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import { withConnection, type ConnectionProps } from "./internal/Connection.ts";
import type { Providers } from "./Providers.ts";

export interface NamespaceProps extends ConnectionProps {
  /**
   * Namespace name: a DNS label of 1 to 63 lowercase letters, digits and
   * hyphens. Immutable; changing it replaces the namespace. A namespace you
   * name is kept on destroy, because Rivet never lets an archived name be used
   * again; one with a generated name is archived.
   * @default ${app}-${stage}-${id}
   */
  name?: string;
}

export interface Namespace extends Resource<
  "Rivet.Namespace",
  NamespaceProps,
  {
    /** The namespace name. */
    name: string;
    /** The control plane the namespace lives on. */
    endpoint: string;
    /** When the namespace was created, in Unix milliseconds. */
    createdAt: number;
  },
  never,
  Providers,
  NamespaceLookup
> {}

/**
 * Props for {@link Namespace.lookup}: find a namespace this
 * stack doesn't manage by its control plane and name.
 */
export interface NamespaceLookup {
  /** Control plane endpoint. */
  endpoint: string;
  /** Admin token for the control plane. */
  token: Redacted.Redacted<string>;
  /** Namespace name. */
  name: string;
}

/**
 * A namespace on a Rivet control plane: an isolated set of node pools and
 * actors. Each stage of an app usually gets its own.
 *
 * Destroying the resource archives the namespace: its instances and their
 * storage are gone for good. Rivet never lets an archived name be used again,
 * so a namespace you gave a `name` is kept instead, and only stops being
 * managed.
 *
 * ### Creating a namespace
 * **Example:** A namespace for this stage
 * ```typescript
 * const namespace = yield* Rivet.Namespace("App", {
 *   endpoint: "https://rivet.example.com",
 *   token: Redacted.make(adminToken),
 * });
 * ```
 *
 * ### Keeping a namespace on destroy
 * **Example:** Name the namespace
 * To manage the kept namespace again, deploy the same name with `--adopt`.
 * ```typescript
 * const namespace = yield* Rivet.Namespace("App", {
 *   endpoint: "https://rivet.example.com",
 *   token: Redacted.make(adminToken),
 *   name: "production",
 * });
 * ```
 *
 * **Example:** Retain a generated name
 * ```typescript
 * const namespace = yield* Rivet.Namespace("App", {
 *   endpoint: "https://rivet.example.com",
 *   token: Redacted.make(adminToken),
 * }).pipe(RemovalPolicy.retain());
 * ```
 *
 * ### Looking up an existing namespace
 * `Namespace.lookup` references a namespace Alchemy doesn't manage (created with
 * the Rivet API or by another stack). It is read during plan/deploy, never
 * created, updated or deleted.
 *
 * **Example:** Reference an existing namespace
 * ```typescript
 * const ns = Rivet.Namespace.lookup({
 *   endpoint: "https://rivet.example.com",
 *   token: Redacted.make(adminToken),
 *   name: "production",
 * });
 * ```
 *
 * @resource
 */
export const Namespace = Resource<Namespace>("Rivet.Namespace");

/** A namespace create returned success but the namespace cannot be read back. */
export class NamespaceVanished extends Data.TaggedError("Rivet.NamespaceVanished")<{
  readonly message: string;
}> {}

/** The namespace's `name` was archived. Rivet never lets one be used again. */
export class NamespaceArchived extends Data.TaggedError("Rivet.NamespaceArchived")<{
  readonly message: string;
}> {}

/** Nodes stayed connected to a namespace, which can't be archived until they stop. */
export class NamespaceStillConnected extends Data.TaggedError("Rivet.NamespaceStillConnected")<{
  readonly message: string;
}> {}

const namespaceName = (id: string, name: string | undefined) =>
  name !== undefined
    ? Effect.succeed(name)
    : createPhysicalName({ id, lowercase: true, maxLength: 63, delimiter: "-" });

/** Whether the name is retired: the namespace serves nothing, now or ever again. */
const isRetired = (ns: Namespaces.Namespace) =>
  ns.status === "archiving" || ns.status === "archived" || ns.status === "failed";

export const NamespaceProvider = () =>
  Provider.effect(
    Namespace,
    Effect.gen(function* () {
      const observe = (connection: ConnectionProps, name: string, wait?: Duration.Input) =>
        Namespaces.listNamespaces({ name }).pipe(
          Effect.map((res) => res.namespaces.find((ns) => ns.name === name)),
          withConnection(connection, wait === undefined ? {} : { unreachableWait: wait }),
        );

      const toAttrs = (connection: ConnectionProps, ns: Namespaces.Namespace) => ({
        name: ns.name,
        endpoint: connection.endpoint,
        createdAt: ns.create_ts,
      });

      return {
        stables: ["name", "endpoint", "createdAt"],
        diff: Effect.fn(function* ({ id, olds, news, output }) {
          if (!isResolved(news)) return undefined;
          const name = output?.name ?? (yield* namespaceName(id, olds?.name));
          if ((yield* namespaceName(id, news.name)) !== name) {
            return { action: "replace" } as const;
          }
          if (news.endpoint !== (output?.endpoint ?? olds?.endpoint)) {
            return { action: "replace" } as const;
          }
        }),
        lookup: Effect.fn(function* ({ endpoint, token, name }) {
          const connection = { endpoint, token };
          const ns = yield* observe(connection, name);
          return ns === undefined || isRetired(ns) ? undefined : toAttrs(connection, ns);
        }),

        read: Effect.fn(function* ({ id, olds, output }) {
          const name = output?.name ?? (yield* namespaceName(id, olds?.name));
          // A control plane that never came up (or is gone) has no namespace
          // to find, and deleting one is a no-op: let it go with its stack
          // after a short wait rather than the full startup budget.
          const ns = yield* observe(olds, name, "30 seconds").pipe(
            Effect.catchTag(
              [
                "BadGateway",
                "ServiceUnavailable",
                "GatewayTimeout",
                "TimeoutError",
                "EngineNotReady",
              ],
              () => Effect.undefined,
            ),
            Effect.catchIf(
              (error) =>
                HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError",
              () => Effect.undefined,
            ),
          );
          // An archived namespace stays listed forever; it is as good as deleted.
          if (ns === undefined || isRetired(ns)) return undefined;
          const attrs = toAttrs(olds, ns);
          // Namespaces carry no tags: one found under a user-chosen name with
          // no prior state may belong to someone else.
          return output !== undefined || olds.name === undefined ? attrs : Unowned(attrs);
        }),
        reconcile: Effect.fn(function* ({ id, news, output, session }) {
          const name = output?.name ?? (yield* namespaceName(id, news.name));
          // Observe
          let ns = yield* observe(news, name);
          // Ensure
          if (ns === undefined) {
            yield* session.note(`Creating namespace ${name}...`);
            ns = yield* Namespaces.createNamespace({ name }).pipe(
              Effect.map((res) => res.namespace),
              Effect.catchTag("NamespaceAlreadyExists", () => observe(news, name)),
              withConnection(news),
            );
          }
          if (ns === undefined) {
            return yield* new NamespaceVanished({
              message: `Rivet namespace ${name} vanished after create`,
            });
          }
          if (isRetired(ns)) {
            return yield* new NamespaceArchived({
              message: `Rivet namespace ${name} is archived, and Rivet never lets an archived name be used again. ${
                news.name === undefined
                  ? "Destroy it, then deploy again for a new one."
                  : "Choose another `name`."
              }`,
            });
          }
          return toAttrs(news, ns);
        }),
        delete: Effect.fn(function* ({ olds, output, session }) {
          // Archiving retires the name for good. A generated name is never
          // asked for again, but one the user chose is: keep that namespace.
          if (olds.name !== undefined) {
            yield* session.note(
              `Keeping namespace ${output.name}: archiving it would retire the name.`,
            );
            return;
          }
          yield* Namespaces.archiveNamespace({ name: output.name }).pipe(
            // Inside the retry below: it bounds each attempt at 20 seconds.
            withConnection(olds, { unreachableWait: "1 minute" }),
            Effect.tapError((error) =>
              error._tag === "NamespaceHasNodes"
                ? session.note(`Waiting for namespace ${output.name}'s nodes to disconnect...`)
                : Effect.void,
            ),
            Effect.retry({
              while: (error) =>
                error._tag === "NamespaceHasNodes" ||
                error._tag === "NamespacePending" ||
                error._tag === "NamespaceBackfillPending",
              schedule: Schedule.spaced("5 seconds"),
              times: 12,
            }),
            Effect.catchTags({
              NamespaceNotFound: () => Effect.void,
              // A failed fork: it serves nothing and its name is retired already.
              NamespaceFailed: () => Effect.void,
              // Engines before 3.1 have no archive endpoint.
              NotFound: () =>
                session.note(
                  `Keeping namespace ${output.name}: its engine is older than 3.1 and can't archive it.`,
                ),
              NamespaceHasNodes: () =>
                Effect.fail(
                  new NamespaceStillConnected({
                    message: `Rivet namespace ${output.name} still has connected nodes after 60s`,
                  }),
                ),
            }),
            // A namespace lives on its control plane: one that no longer
            // answers took the namespace with it.
            Effect.catchTag(
              [
                "BadGateway",
                "ServiceUnavailable",
                "GatewayTimeout",
                "TimeoutError",
                "EngineNotReady",
              ],
              () =>
                session.note(
                  `Rivet namespace ${output.name}'s control plane is unreachable; dropping it.`,
                ),
            ),
            Effect.catchIf(
              (error) =>
                HttpClientError.isHttpClientError(error) && error.reason._tag === "TransportError",
              () =>
                session.note(
                  `Rivet namespace ${output.name}'s control plane is unreachable; dropping it.`,
                ),
            ),
          );
        }),
      };
    }),
  );
