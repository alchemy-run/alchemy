import * as Railway from "@alchemy.run/railway";
import * as Output from "alchemy/Output";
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
      const project = props.project ?? (yield* Railway.Project(`${id}Project`, {}));
      const postgres = yield* Railway.Postgres(`${id}Postgres`, {
        project,
        environment: props.environment,
        region: props.region,
        image: props.image,
        public: false,
      });
      return {
        url: postgres.connectionUri.pipe(
          Output.map((uri) => uri.pipe(Redacted.value, privateUrl, Redacted.make)),
        ),
        network: { kind: "railway" as const, project, environment: props.environment },
        shardGroups: yield* clusterShardGroups(id),
      };
    }),
  );
