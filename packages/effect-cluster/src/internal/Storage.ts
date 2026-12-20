/**
 * Where a runner keeps the cluster's messages and runner registrations, and
 * the model's objects: Effect Cluster's SQL storage, with or without the
 * right to migrate it.
 *
 * @internal
 */
import { NodeCrypto } from "@effect/platform-node";
import {
  type MessageStorage,
  type RunnerStorage,
  type ShardingConfig,
  SqlMessageStorage,
  SqlRunnerStorage,
} from "effect/cluster";
import * as Layer from "effect/Layer";
import type { SqlClient } from "effect/sql/SqlClient";
import { ObjectSchema } from "./ObjectSchema.ts";
import { migrate, verifyMigrated } from "./ObjectStorage.ts";

/** The cluster's storage, over the database's client. */
export type ClusterStorage = Layer.Layer<
  MessageStorage.MessageStorage | RunnerStorage.RunnerStorage | ObjectSchema,
  never,
  SqlClient | ShardingConfig.ShardingConfig
>;

/**
 * Creates its tables as the runner starts, as the Alchemy bootstrap's runners
 * always have: the connection needs DDL rights. Effect Cluster's runner
 * storage reports a failed migration as a defect, as its own `"sql"` storage does.
 */
export const withMigrations: ClusterStorage = Layer.mergeAll(
  SqlMessageStorage.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  Layer.orDie(SqlRunnerStorage.layer),
  Layer.succeed(ObjectSchema, { ensure: migrate }),
);

/**
 * Expects its tables to exist already, and never creates one: the connection
 * needs DML rights only. A table that is missing or out of date fails the
 * runner with a message that names the fix.
 */
export const withoutMigrations: ClusterStorage = Layer.mergeAll(
  SqlMessageStorage.layerStorage({}).pipe(Layer.provide(NodeCrypto.layerDigest)),
  SqlRunnerStorage.layerStorage({}),
  Layer.succeed(ObjectSchema, { ensure: verifyMigrated }),
);

/** Migrates the tables of the cluster's storage and returns: run it with the owner's connection. */
export const migrations: Layer.Layer<never, never, SqlClient> = Layer.mergeAll(
  SqlMessageStorage.layerMigrations({}),
  SqlRunnerStorage.layerMigrations({}),
);
