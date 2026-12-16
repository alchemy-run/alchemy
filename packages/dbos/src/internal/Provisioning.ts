import { OwnedBySomeoneElse } from "alchemy/AdoptPolicy";
import { createPhysicalName } from "alchemy/PhysicalName";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Semaphore from "effect/Semaphore";
import { type Application, migrate } from "../Application.ts";
import { makeClient } from "../Client.ts";

export interface ResourceProps {
  /** The DBOS application that owns the resource. */
  application: Application;
  /** Physical name. Defaults to a unique name for this stack and stage. */
  name?: string;
}

export const resourceName = (id: string, name?: string) =>
  name === undefined ? createPhysicalName({ id }) : Effect.succeed(name);

// Rotating credentials does not move a queue or a schedule.
const database = (app: Application) => {
  const url = new URL(Redacted.value(app.systemDatabaseUrl));
  return [url.host, url.pathname, app.systemDatabaseSchemaName ?? "dbos"].join("/");
};

export const moved = (olds: ResourceProps, news: ResourceProps) =>
  news.name !== olds.name ||
  news.application.name !== olds.application.name ||
  database(news.application) !== database(olds.application);

// Only reconcile may migrate. Concurrent first creates share a system schema.
const migrations = Semaphore.makeUnsafe(1);
export const provision = (application: Application) =>
  migrations
    .withPermits(1)(migrate(application))
    .pipe(Effect.andThen(makeClient(application)));

// Before the first deployment the system tables may not exist. Keep plan
// read-only and propagate connection, permissions and all other SQL errors.
export const observe = <T extends { applicationName?: string }>(
  application: Application,
  name: string,
  query: () => Promise<T | null>,
) =>
  Effect.tryPromise(query).pipe(
    Effect.catchIf(
      ({ cause }) =>
        typeof cause === "object" && cause !== null && "code" in cause && cause.code === "42P01",
      () => Effect.succeed(null),
    ),
    Effect.flatMap((row) =>
      row && row.applicationName !== application.name
        ? Effect.fail(
            new OwnedBySomeoneElse({
              message: `'${name}' does not belong to application '${application.name}'.`,
            }),
          )
        : Effect.succeed(row),
    ),
  );
