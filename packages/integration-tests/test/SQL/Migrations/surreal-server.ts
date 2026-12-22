import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { createServer } from "node:net";
import { delimiter, join } from "node:path";
import {
  makeStatementExecutor,
  MigrationError,
  migrationError,
  type SqlExecutor,
} from "@alchemy.run/sql/Migrations";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";

const executable = (path: string) => {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/** The SurrealDB server to test against: `SURREAL_BIN`, or `surreal` on the PATH. */
export const surrealBin =
  process.env.SURREAL_BIN ??
  (process.env.PATH ?? "")
    .split(delimiter)
    .map((dir) => join(dir, "surreal"))
    .find(executable);

interface Entry {
  readonly status: "OK" | "ERR";
  readonly result: unknown;
  readonly details?: { readonly kind?: string } | null;
}

export interface SurrealDatabase {
  /** Run SurrealQL and return every statement's result, failing on the first error. */
  readonly run: (sql: string) => Effect.Effect<unknown[], MigrationError>;
  readonly executor: SqlExecutor;
  /** Every script `executor` sent. */
  readonly sent: string[];
}

/** An in-memory SurrealDB; each `database` call opens an empty database of its own. */
export class SurrealServer extends Context.Service<
  SurrealServer,
  { readonly database: Effect.Effect<SurrealDatabase, MigrationError> }
>()("test/SurrealServer") {}

const freePort = Effect.promise(
  () =>
    new Promise<number>((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        server.close(() =>
          typeof address === "object" && address !== null
            ? resolve(address.port)
            : reject(new Error("no port")),
        );
      });
    }),
);

const start = Effect.fn(function* (bin: string) {
  const port = yield* freePort;
  yield* Effect.acquireRelease(
    Effect.sync(() =>
      spawn(
        bin,
        ["start", "--user", "root", "--pass", "root", "--bind", `127.0.0.1:${port}`, "memory"],
        { stdio: "ignore" },
      ),
    ),
    (child) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null || child.signalCode !== null) return resolve();
            child.once("exit", () => resolve());
            child.kill();
          }),
      ),
  );
  const url = `http://127.0.0.1:${port}`;
  yield* Effect.tryPromise({
    try: async () => {
      if (!(await fetch(`${url}/health`)).ok) throw new Error("not healthy");
    },
    catch: migrationError("Starting SurrealDB"),
  }).pipe(Effect.retry({ schedule: Schedule.spaced("50 millis"), times: 200 }));
  return url;
});

export const SurrealServerLive = Layer.effect(
  SurrealServer,
  Effect.gen(function* () {
    if (surrealBin === undefined) {
      return { database: Effect.fail(new MigrationError({ message: "no surreal binary" })) };
    }
    const url = yield* start(surrealBin);
    let count = 0;
    const send = (sql: string, database?: string) =>
      Effect.tryPromise({
        try: async () => {
          const response = await fetch(`${url}/sql`, {
            method: "POST",
            headers: {
              accept: "application/json",
              authorization: `Basic ${btoa("root:root")}`,
              ...(database && { "surreal-ns": "test", "surreal-db": database }),
            },
            body: sql,
          });
          if (!response.ok) throw new Error(await response.text());
          const entries = (await response.json()) as Entry[];
          // A failed statement still answers 200.
          const errors = entries.filter((entry) => entry.status === "ERR");
          const error = errors.find((e) => e.details?.kind !== "NotExecuted") ?? errors[0];
          if (error) throw new Error(String(error.result), { cause: error.details?.kind });
          return entries.map((entry) => entry.result);
        },
        catch: (error) =>
          new MigrationError({
            message: migrationError("SurrealQL")(error).message,
            conflict: error instanceof Error && error.cause === "TransactionConflict",
          }),
      });
    yield* send("DEFINE NAMESPACE test;");
    return {
      database: Effect.gen(function* () {
        const name = `db${count++}`;
        yield* send(`USE NS test; DEFINE DATABASE ${name};`);
        const sent: string[] = [];
        const run = (sql: string) => send(sql, name);
        return {
          run,
          sent,
          executor: makeStatementExecutor({
            dialect: "surrealql",
            batch: "transaction",
            execute: (sql) =>
              Effect.suspend(() => {
                sent.push(sql);
                return run(sql);
              }).pipe(Effect.map((results) => results.at(-1) as Array<Record<string, unknown>>)),
          }),
        };
      }),
    };
  }),
);
