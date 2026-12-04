import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
import { retain } from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { clusterShardGroups, Database as ClusterDatabase } from "../Database.ts";

export interface DatabaseProps {
  /**
   * Railway Project the database and the pool's runners run in.
   * @default a Project of the database's own
   */
  project?: Railway.PostgresProps["project"];
  /**
   * Environment of {@link project} to run in.
   * @default the project's primary environment
   */
  environment?: Railway.PostgresProps["environment"];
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
   * (`{name}.railway.internal`). Unique per project. Changing it renames
   * the service in place.
   * @default generated from the stack, stage and id
   */
  name?: string;
  /**
   * Keep the Postgres service and its volume when the database is removed
   * from the stack or the stage is destroyed. Only the database is kept,
   * not a project it creates for itself.
   * @default the removal policy around the database, else `false`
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
 * ### Keeping the database
 * **Example:** A named database that outlives its stage
 * ```typescript
 * export const Database = ClusterRailway.Database("Cluster", {
 *   project: Project,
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
      // Resolved before `retain` applies, so it keeps only the database: a
      // project or environment given as an Effect is declared here, outside it.
      const project = Effect.isEffect(props.project)
        ? yield* props.project
        : (props.project ?? (yield* Railway.Project(`${id}Project`, {})));
      const environment = Effect.isEffect(props.environment)
        ? yield* props.environment
        : props.environment;
      const declared = Railway.Postgres(`${id}Postgres`, {
        project,
        environment,
        region: props.region,
        image: props.image,
        name: props.name,
        public: false,
      });
      // Left out, a removal policy set around the stack still applies.
      const postgres = yield* props.retain === undefined
        ? declared
        : declared.pipe(retain(props.retain));
      return {
        url: postgres.connectionUri.pipe(Output.map((uri) => Redacted.make(privateUrl(uri)))),
        network: { kind: "railway" as const, project, environment },
        shardGroups: yield* clusterShardGroups(id),
      };
    }),
  );
