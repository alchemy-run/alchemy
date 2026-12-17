import { DBOSClient } from "@dbos-inc/dbos-sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { Application } from "./Application.ts";

/** Open a scoped producer connection without registering or starting a worker. */
export const makeClient = (application: Application) =>
  Effect.acquireRelease(
    Effect.tryPromise(() =>
      DBOSClient.create({
        applicationName: application.name,
        systemDatabaseUrl: Redacted.value(application.systemDatabaseUrl),
        systemDatabaseSchemaName: application.systemDatabaseSchemaName,
      }),
    ),
    (client) => Effect.promise(() => client.destroy()),
  );

/** The SDK client for this application's producers, readers and operators. */
export class Client extends Context.Service<Client, DBOSClient>()("DBOS/Client") {
  static layer(application: Application) {
    return Layer.effect(Client, makeClient(application));
  }
}

export type TransactionClient = Parameters<DBOSClient["enqueueInTransaction"]>[0];
