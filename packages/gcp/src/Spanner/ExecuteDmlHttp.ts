import * as spanner from "@distilled.cloud/gcp/spanner_v1";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";
import * as GCPBindings from "../GCPBindings.ts";
import { grantFor } from "../HttpBinding.ts";
import type { Database } from "./Database.ts";
import { DmlFailed, ExecuteDml } from "./ExecuteDml.ts";

/**
 * HTTP implementation of {@link ExecuteDml}.
 *
 * Reuses one multiplexed session per database for the life of the runtime
 * instance. A session the server has dropped (`SessionNotFound`) is replaced
 * once and the transaction run again: nothing of it was kept.
 *
 * @layer
 * @provides GCP.Spanner.ExecuteDml
 */
export const ExecuteDmlHttp = Layer.effect(
  ExecuteDml,
  Effect.gen(function* () {
    const bind = yield* GCPBindings.Bind;
    const createSession = yield* GCPBindings.withCredentials(
      spanner.createProjectsInstancesDatabasesSessions,
    );
    const executeBatchDml = yield* GCPBindings.withCredentials(
      spanner.executeBatchDmlProjectsInstancesDatabasesSessions,
    );
    const commit = yield* GCPBindings.withCredentials(
      spanner.commitProjectsInstancesDatabasesSessions,
    );
    // Session names by database name; plain values, safe to keep per instance.
    const sessions = new Map<string, string>();
    const lock = yield* Semaphore.make(1);

    const sessionFor = (database: string, stale?: string) =>
      lock.withPermits(1)(
        Effect.gen(function* () {
          const cached = sessions.get(database);
          if (cached !== undefined && cached !== stale) return cached;
          const session = yield* createSession({ session: { multiplexed: true }, database });
          const name = session.name ?? "";
          sessions.set(database, name);
          return name;
        }),
      );

    return Effect.fn(function* (database: Database) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* bind`GCP.Spanner.ExecuteDml(${database})`({
          iam: [
            grantFor({ role: "roles/spanner.databaseUser", on: "spanner.database" }, database.name),
          ],
        });
      }
      const name = yield* database.name;

      const within = Effect.fn(function* (session: string, statements: ReadonlyArray<string>) {
        const result = yield* executeBatchDml({
          transaction: { begin: { readWrite: {} } },
          seqno: "1",
          statements: statements.map((sql) => ({ sql })),
          session,
        });
        if (result.status?.code) {
          return yield* new DmlFailed({
            message:
              result.status.message ?? `Spanner refused a statement (code ${result.status.code}).`,
            statement: result.resultSets?.length ?? 0,
          });
        }
        const transactionId = result.resultSets?.[0]?.metadata?.transaction?.id;
        if (transactionId === undefined) {
          return yield* new DmlFailed({
            message: "Spanner began no transaction for the statements.",
            statement: 0,
          });
        }
        // A multiplexed session commits with the token its last statement gave.
        yield* commit({ transactionId, precommitToken: result.precommitToken, session });
      });

      return Effect.fn(`GCP.Spanner.ExecuteDml(${database.LogicalId})`)(function* (
        statements: ReadonlyArray<string>,
      ) {
        if (statements.length === 0) return;
        const databaseName = yield* name;
        const session = yield* sessionFor(databaseName);
        yield* within(session, statements).pipe(
          Effect.catchTag("SessionNotFound", () =>
            Effect.flatMap(sessionFor(databaseName, session), (fresh) => within(fresh, statements)),
          ),
        );
      });
    });
  }),
);
