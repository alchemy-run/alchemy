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
   * (`{name}.railway.internal`).
   * @default generated from the stack, stage and id
   */
  name?: string;
  /**
   * Keep the Postgres service and its volume when Alchemy would delete
   * them. Railway deletes a database with its project or environment, so
   * keep those too.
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
 * ### Keeping the database
 * **Example:** A named database kept when it leaves the stack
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
      const project =
        (yield* yieldDeclared(props.project)) ?? (yield* Railway.Project(`${id}Project`, {}));
      const environment = yield* yieldDeclared(props.environment);
      const declared = Railway.Postgres(`${id}Postgres`, {
        project,
        environment,
        region: props.region,
        image: props.image,
        name: props.name,
        public: false,
      });
      const postgres = yield* props.retain === true
        ? declared.pipe(RemovalPolicy.retain())
        : declared;
      return {
        url: postgres.connectionUri.pipe(Output.map((uri) => Redacted.make(privateUrl(uri)))),
        network: { kind: "railway" as const, project, environment },
        shardGroups: yield* clusterShardGroups(id),
      };
    }),
  );
