import * as Docker from "@alchemy.run/docker";
import * as WorkerdDocker from "@alchemy.run/workerd/Docker";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** A Versity S3 Gateway on the local swarm: the bucket the pool's nodes share. */
export const Bucket = WorkerdDocker.VersityBucket("DefaultState");

/** The overlay network the nodes are on, which the suite's database joins. */
export const Network = Docker.Network("DefaultCluster", { driver: "overlay" });

/** The name the nodes resolve the database by, on their network. */
export const DATABASE_HOST = "workerd-test-postgres";

/** A test password: the database exists only for this suite. */
export const DATABASE_PASSWORD = Redacted.make("workerd-test-password");

/** A Postgres on the nodes' network, for the Hyperdrive binding to reach. */
export const Postgres = Effect.gen(function* () {
  const network = yield* Network;
  return yield* Docker.Service("DefaultPostgres", {
    image: "postgres:17-alpine",
    environment: { POSTGRES_PASSWORD: Redacted.value(DATABASE_PASSWORD) },
    networks: [{ name: network.name, aliases: [DATABASE_HOST] }],
    replicas: 1,
  });
});

/** Two nodes on the local swarm. */
export const Default = WorkerdDocker.SwarmPool("Default", { replicas: 2, network: Network }).pipe(
  Layer.provide(Bucket),
);
