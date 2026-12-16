import * as Railway from "@alchemy.run/railway";
import type { PropsInput } from "alchemy/Input";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { yieldDeclared } from "alchemy/Util/effect";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { clusterShardGroups, Database as ClusterDatabase } from "../Database.ts";

type PostgresInput = PropsInput<Railway.PostgresProps>;

export interface DatabaseProps {
  /**
   * Railway Project the database and the pool's runners run in.
   * @default a Project of the database's own
   */
  project?: PostgresInput["project"];
  /**
   * Environment of {@link project} to run in.
   * @default the project's primary environment
   */
  environment?: PostgresInput["environment"];
  /**
   * Railway region of the database and its volume, such as `us-west2`.
   * @default the workspace's default region
   */
  region?: string;
  /**
   * Postgres image.
   * @default "ghcr.io/railwayapp-templates/postgres-ssl:16"
   */
  image?: string;
  /**
   * Name of the Postgres service, which is also its private hostname
   * (`{name}.railway.internal`). Unique per project. Changing it alone
   * renames the service in place and keeps its volume; changing
   * {@link project}, {@link environment} or {@link region} replaces the
   * database, and its data is not copied.
   * @default generated from the stack, stage and id
   */
  name?: PostgresInput["name"];
  /**
   * Keep the Postgres service and its volume when Alchemy would delete
   * them, along with the project the database creates when {@link project}
   * is omitted. A {@link project} or {@link environment} you pass is left
   * to its own removal policy, and Railway deletes a database with its
   * project or environment, so retain those too. `false` leaves any
   * removal policy around the Layer in effect.
   * @default false
   */
  retain?: boolean;
}

/**
 * Railway's private URL asks for `sslmode=no-verify`, which only
 * node-postgres reads. The private network needs no TLS, so connect without.
 */
const privateUrl = (uri: string) => {
  const url = new URL(uri);
  url.searchParams.set("sslmode", "disable");
  return url.toString();
};

/**
 * The database an Effect Cluster coordinates through, on Railway, as a
 * `Cluster.Database` Layer: a `Railway.Postgres` in a Railway project, which
 * the pool's runners join. Runners connect to it directly over the
 * project's private network at `{name}.railway.internal:5432`, never
 * through a connection pooler, so their shard locks (session advisory
 * locks) hold for as long as their connection does. It has no public TCP
 * proxy.
 *
 * A database already running elsewhere works too: pass its URL to
 * `Cluster.Database.fromUrl`, and give the pool a `project`.
 *
 * ### Running the database on Railway
 * **Example:** Postgres in a project of its own
 * ```typescript
 * export const Database = ClusterRailway.Database("Cluster");
 * ```
 *
 * **Example:** Postgres in your app's project
 * ```typescript
 * export const Project = Railway.Project("App");
 * export const Database = ClusterRailway.Database("Cluster", { project: Project });
 * ```
 *
 * ### Naming and keeping the database
 * A `name` sets the private hostname runners connect to. Renaming it later
 * updates the service in place and keeps its data. Changing `project`,
 * `environment` or `region` replaces the database, and its data is not
 * migrated. `retain: true` keeps the service and its volume when the
 * database leaves the stack or the stack is destroyed, and the project the
 * database creates for itself too. Railway deletes a project's or an
 * environment's databases with it, so retain a project or environment you
 * pass as well.
 *
 * **Example:** A database kept with the project it creates
 * ```typescript
 * export const Database = ClusterRailway.Database("Cluster", { retain: true });
 * ```
 *
 * **Example:** A named database kept with your project and environment
 * ```typescript
 * export const Project = Railway.Project("App").pipe(RemovalPolicy.retain());
 * export const Staging = Railway.Environment("Staging", { project: Project }).pipe(
 *   RemovalPolicy.retain(),
 * );
 * export const Database = ClusterRailway.Database("Cluster", {
 *   project: Project,
 *   environment: Staging,
 *   name: "cluster-db",
 *   retain: true,
 * });
 * ```
 *
 * @primitive
 */
export const Database = (id: string, props: DatabaseProps = {}) =>
  Layer.effect(
    ClusterDatabase,
    Effect.gen(function* () {
      if (globalThis.__ALCHEMY_RUNTIME__) {
        // Runners read their database from their own environment at runtime.
        return { url: Redacted.make(""), shardGroups: undefined as never };
      }
      const retained = <A, R>(declared: Effect.Effect<A, never, R>) =>
        props.retain === true ? declared.pipe(RemovalPolicy.retain()) : declared;
      // A caller's project or environment given as an Effect is declared here,
      // outside `retained`, so `retain` leaves it to its own removal policy.
      const project =
        (yield* yieldDeclared(props.project)) ??
        (yield* retained(Railway.Project(`${id}Project`, {})));
      const environment = yield* yieldDeclared(props.environment);
      const postgres = yield* retained(
        Railway.Postgres(`${id}Postgres`, {
          project,
          environment,
          region: props.region,
          image: props.image,
          name: props.name,
          public: false,
        }),
      );
      return {
        url: postgres.connectionUri.pipe(
          Output.map((uri) => uri.pipe(Redacted.value, privateUrl, Redacted.make)),
        ),
        network: { kind: "railway" as const, project, environment },
        shardGroups: yield* clusterShardGroups(id),
      };
    }),
  );
