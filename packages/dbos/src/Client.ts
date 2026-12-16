import { DBOSClient } from "@dbos-inc/dbos-sdk";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type { Application } from "./Application.ts";
import type { Workflow } from "./Workflow.ts";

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

export type EnqueueOptions = Omit<
  Parameters<DBOSClient["enqueue"]>[0],
  | "workflowName"
  | "workflowClassName"
  | "workflowConfigName"
  | "objectName"
  | "objectID"
  | "applicationName"
  | "serializationType"
>;

const submit = <P, A, E>(
  workflow: Workflow<P, A, E>,
  payload: P,
  options: EnqueueOptions,
  transaction?: TransactionClient,
) =>
  Effect.gen(function* () {
    const client = yield* Client;
    const input = yield* workflow.encode(payload);
    const params = {
      ...options,
      workflowName: workflow.name,
      workflowID: options.workflowID ?? workflow.workflowID(payload),
    };
    const handle = yield* Effect.tryPromise(() =>
      transaction
        ? client.enqueueInTransaction(transaction, params, input)
        : client.enqueue(params, input),
    );
    return workflow.handle(handle);
  });

/** Queue work for a worker that registered this workflow, even if it is currently offline. */
export const enqueue = <P, A, E>(
  workflow: Workflow<P, A, E>,
  payload: P,
  options: EnqueueOptions,
) => submit(workflow, payload, options);

/**
 * Enqueue on the open pg transaction that writes the application data.
 * It must use the same database as the client. Wait for the result only after commit.
 */
export const enqueueInTransaction = <P, A, E>(
  transaction: TransactionClient,
  workflow: Workflow<P, A, E>,
  payload: P,
  options: EnqueueOptions,
) => submit(workflow, payload, options, transaction);

/** Reopen a run by ID with the workflow's result and failure schemas. */
export const getRun = <P, A, E>(workflow: Workflow<P, A, E>, workflowID: string) =>
  Client.useSync((client) => workflow.handle(client.retrieveWorkflow(workflowID)));
