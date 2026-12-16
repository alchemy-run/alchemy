import { DBOS, type DBOSConfig } from "@dbos-inc/dbos-sdk";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";

/** A worker and its producers must agree on all three values. */
export interface Application {
  readonly name: string;
  readonly systemDatabaseUrl: Redacted.Redacted<string>;
  readonly systemDatabaseSchemaName?: string;
}

/** Read the connection supplied to each process by a DBOS pool. */
export const applicationFromEnv = Effect.gen(function* () {
  return {
    name: yield* Config.String("DBOS_APPLICATION_NAME"),
    systemDatabaseUrl: yield* Config.Redacted("DBOS_SYSTEM_DATABASE_URL"),
    systemDatabaseSchemaName: yield* Config.String("DBOS_SYSTEM_DATABASE_SCHEMA").pipe(
      Config.withDefault("dbos"),
    ),
  } satisfies Application;
});

/** Migrate once with a privileged connection before launching workers with runMigrations disabled. */
export const migrate = (application: Application, applicationRole?: string) =>
  Effect.tryPromise(() =>
    DBOS.migrate(Redacted.value(application.systemDatabaseUrl), {
      schemaName: application.systemDatabaseSchemaName,
      applicationRole,
    }),
  );

export interface LaunchOptions extends Pick<
  DBOSConfig,
  | "applicationVersion"
  | "executorID"
  | "listenQueues"
  | "runMigrations"
  | "systemDatabasePoolSize"
  | "systemDatabasePollingConcurrency"
  | "logLevel"
  | "enableOTLP"
  | "tracingEnabled"
> {
  /** Clear SDK registrations when testing multiple launches in one process. */
  readonly deregister?: boolean;
  /** How long to drain in-flight work before disconnecting. Defaults to 10 seconds. */
  readonly workflowCompletionTimeoutMS?: number;
}

// The SDK singleton is not yet initialized while its first launch is in flight.
let starting = false;

/**
 * Start a worker after declaring its objects and registering its workflows.
 * Keep this scope open for the lifetime of the process. The SDK owns recovery
 * and drains in-flight workflows before the scope releases their services.
 * Applications already running DBOS can keep their own launch and shutdown.
 */
export const launch = (application: Application, options: LaunchOptions = {}) => {
  const { deregister, workflowCompletionTimeoutMS = 10_000, ...config } = options;
  const shutdown = () => DBOS.shutdown({ deregister, workflowCompletionTimeoutMS });
  return Effect.acquireRelease(
    Effect.tryPromise(async () => {
      if (starting || DBOS.isInitialized())
        throw new Error("DBOS already has a worker in this process");
      starting = true;
      try {
        DBOS.setConfig({
          ...config,
          name: application.name,
          systemDatabaseUrl: Redacted.value(application.systemDatabaseUrl),
          systemDatabaseSchemaName: application.systemDatabaseSchemaName,
        });
        await DBOS.launch();
      } catch (error) {
        await shutdown();
        throw error;
      } finally {
        starting = false;
      }
    }),
    () => Effect.promise(shutdown),
  );
};
