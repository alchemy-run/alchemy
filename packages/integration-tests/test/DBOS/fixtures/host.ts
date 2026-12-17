import * as Docker from "@alchemy.run/docker";
import * as Test from "@alchemy.run/test/Alchemy";
import * as Core from "@alchemy.run/test/Core";
import { PgClient } from "@effect/sql-pg";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import type { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Redacted from "effect/Redacted";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { SqlClient } from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

// The test runner loads files concurrently in one process. Hold the SDK
// registry from the first registration through shutdown and deregistration.
const registry = Semaphore.makeUnsafe(1);
export const acquireRegistry = registry.takeScoped(1);

export const postgres = Effect.fn(function* (stack: Core.ScratchStack) {
  if (!process.env.NO_DESTROY) yield* stack.destroy();
  const db = yield* stack.deploy(
    Docker.Container("Postgres", {
      image: "postgres:17-alpine",
      environment: { POSTGRES_PASSWORD: "dbos" },
      ports: [{ external: 0, internal: 5432, hostIp: "127.0.0.1" }],
      start: true,
    }),
  );
  const url = Redacted.make(`postgres://postgres:dbos@127.0.0.1:${db.ports["5432/tcp"]}/postgres`);
  yield* Effect.flatMap(SqlClient, (sql) => sql`SELECT 1`).pipe(
    Effect.provide(PgClient.layer({ url, maxConnections: 1 })),
    Effect.retry({ schedule: Schedule.spaced("1 second"), times: 30 }),
  );
  return url;
});

interface Host {
  readonly test: Test.TestApi["test"];
  readonly url: Effect.Effect<string>;
  readonly deploy: (
    version: 0 | 1,
  ) => Effect.Effect<void, unknown, ChildProcessSpawner | Path.Path>;
}

/**
 * DBOS registers workflows process-wide and dispatches them by application
 * version. Route requests to the new process while the old one drains its work.
 */
export const makeHost = (
  name: string,
  file: string,
  fixture: string,
  env: Record<string, string> = {},
): Host => {
  const options = { providers: Docker.providers() };
  const { test, beforeAll, afterAll } = Test.make(options);
  const stack = Core.scratchStack(options, name, file);

  const servers = beforeAll(Effect.flatMap(Effect.scope, (scope) => Scope.fork(scope, "parallel")));
  const database = beforeAll(postgres(stack), { timeout: 180_000 });
  const addresses = new Map<0 | 1, string>();
  let url = "";

  const deploy = Effect.fn(function* (version: 0 | 1) {
    const running = addresses.get(version);
    if (running !== undefined) {
      url = running;
      return;
    }
    const path = yield* Path.Path;
    const connection = yield* database;
    const scope = yield* servers;
    const child = yield* ChildProcess.make("bun", [path.join(import.meta.dirname, fixture)], {
      env: { ...env, DATABASE_URL: connection, APP_VERSION: String(version) },
      extendEnv: true,
      stderr: "inherit",
      forceKillAfter: "10 seconds",
    }).pipe(Scope.provide(scope));
    const address = yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.tap((line) => Effect.log(line)),
      Stream.filter((line) => line.startsWith("http://127.0.0.1:")),
      Stream.runHead,
      Effect.timeout("60 seconds"),
    );
    if (Option.isNone(address))
      return yield* Effect.fail(new Error(`${fixture} exited before serving`));
    addresses.set(version, address.value);
    url = address.value;
  });

  beforeAll(deploy(0));
  afterAll(Effect.flatMap(servers, (scope) => Scope.close(scope, Exit.void)));
  afterAll.skipIf(!!process.env.NO_DESTROY)(stack.destroy(), { timeout: 120_000 });

  return { test, url: Effect.sync(() => url), deploy };
};
